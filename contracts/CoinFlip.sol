// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @title Two-player, equal-stake coin flip. TESTNET ONLY, unaudited.
/// @notice Fairness: the creator locks in a hash of a secret before the joiner
/// picks a random number, and the joiner picks without seeing the secret. The
/// winner is decided by hashing both, so neither player can steer the result
/// as long as their own number is random. A creator who dislikes the result
/// can only refuse to reveal, and that hands the whole pot to the joiner.
contract CoinFlip {
    enum Status {
        None,
        Open,
        Joined,
        Settled,
        Cancelled
    }

    struct Match {
        address creator;
        address joiner;
        address inviteKey;
        address winner;
        uint64 revealDeadline;
        Status status;
        bytes32 commitment;
        bytes32 joinerRandom;
    }

    uint64 public constant REVEAL_WINDOW = 10 minutes;

    IERC20 public immutable token;
    uint256 public immutable stake;

    uint256 public matchCount;
    mapping(uint256 => Match) private _matches;
    /// @dev A reused secret would already be public, so its hash is refused.
    mapping(bytes32 => bool) public commitmentUsed;

    event Created(uint256 indexed id, address indexed creator, bytes32 commitment);
    event Joined(uint256 indexed id, address indexed joiner, bytes32 joinerRandom, uint64 revealDeadline);
    /// @dev secret is zero when the creator timed out. Anyone can recheck a flip
    /// with creatorWins(id, secret, joinerRandom).
    event Settled(uint256 indexed id, address indexed winner, bytes32 secret, bool byTimeout);
    event Cancelled(uint256 indexed id);

    error TestnetOnly();
    error BadInput();
    error CommitmentReused();
    error WrongStatus();
    error NotCreator();
    error CannotJoinOwnMatch();
    error BadInvite();
    error BadSecret();
    error RevealWindowClosed();
    error RevealWindowOpen();
    error TransferFailed();

    constructor(IERC20 token_, uint256 stake_) {
        // Base Sepolia, or a local development chain.
        if (block.chainid != 84532 && block.chainid != 31337) revert TestnetOnly();
        if (address(token_).code.length == 0 || stake_ == 0) revert BadInput();
        token = token_;
        stake = stake_;
    }

    /// @param commitment commitmentOf(secret, msg.sender)
    /// @param inviteKey address of a one-time key whose private half is in the
    /// QR code. Only someone who scanned the code can join.
    /// @dev Any ETH sent is passed to inviteKey, to cover the friend's gas.
    function create(bytes32 commitment, address inviteKey) external payable returns (uint256 id) {
        if (commitment == 0 || inviteKey == address(0)) revert BadInput();
        if (commitmentUsed[commitment]) revert CommitmentReused();
        commitmentUsed[commitment] = true;

        id = ++matchCount;
        Match storage m = _matches[id];
        m.creator = msg.sender;
        m.inviteKey = inviteKey;
        m.status = Status.Open;
        m.commitment = commitment;
        emit Created(id, msg.sender, commitment);

        _pull(msg.sender);
        if (msg.value != 0) {
            (bool ok,) = inviteKey.call{value: msg.value}("");
            if (!ok) revert TransferFailed();
        }
    }

    /// @param joinerRandom fresh random number from the joiner's phone
    /// @param inviteSig signature by the invite key over inviteDigest(id, msg.sender)
    function join(uint256 id, bytes32 joinerRandom, bytes calldata inviteSig) external {
        Match storage m = _matches[id];
        if (m.status != Status.Open) revert WrongStatus();
        if (msg.sender == m.creator) revert CannotJoinOwnMatch();
        if (_recover(inviteDigest(id, msg.sender), inviteSig) != m.inviteKey) revert BadInvite();

        uint64 deadline = uint64(block.timestamp) + REVEAL_WINDOW;
        m.joiner = msg.sender;
        m.joinerRandom = joinerRandom;
        m.revealDeadline = deadline;
        m.status = Status.Joined;
        emit Joined(id, msg.sender, joinerRandom, deadline);

        _pull(msg.sender);
    }

    /// @notice Reveals the creator's secret, flips the coin and pays the winner.
    function reveal(uint256 id, bytes32 secret) external {
        Match storage m = _matches[id];
        if (m.status != Status.Joined) revert WrongStatus();
        if (block.timestamp > m.revealDeadline) revert RevealWindowClosed();
        if (commitmentOf(secret, m.creator) != m.commitment) revert BadSecret();
        _settle(id, m, creatorWins(id, secret, m.joinerRandom) ? m.creator : m.joiner, secret, false);
    }

    /// @notice If the creator never reveals, the joiner takes the pot.
    function claimTimeout(uint256 id) external {
        Match storage m = _matches[id];
        if (m.status != Status.Joined) revert WrongStatus();
        if (block.timestamp <= m.revealDeadline) revert RevealWindowOpen();
        _settle(id, m, m.joiner, 0, true);
    }

    /// @notice The creator can take the stake back until somebody joins.
    function cancel(uint256 id) external {
        Match storage m = _matches[id];
        if (m.status != Status.Open) revert WrongStatus();
        if (msg.sender != m.creator) revert NotCreator();
        m.status = Status.Cancelled;
        emit Cancelled(id);
        _push(m.creator, stake);
    }

    function getMatch(uint256 id) external view returns (Match memory) {
        return _matches[id];
    }

    function commitmentOf(bytes32 secret, address creator) public pure returns (bytes32) {
        return keccak256(abi.encode(secret, creator));
    }

    function inviteDigest(uint256 id, address joiner) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), id, joiner));
    }

    function creatorWins(uint256 id, bytes32 secret, bytes32 joinerRandom) public view returns (bool) {
        return uint256(keccak256(abi.encode(address(this), id, secret, joinerRandom))) & 1 == 0;
    }

    function _settle(uint256 id, Match storage m, address winner, bytes32 secret, bool byTimeout) private {
        m.status = Status.Settled;
        m.winner = winner;
        emit Settled(id, winner, secret, byTimeout);
        _push(winner, stake * 2);
    }

    function _pull(address from) private {
        if (!token.transferFrom(from, address(this), stake)) revert TransferFailed();
    }

    function _push(address to, uint256 amount) private {
        if (!token.transfer(to, amount)) revert TransferFailed();
    }

    function _recover(bytes32 digest, bytes calldata sig) private pure returns (address signer) {
        if (sig.length != 65) revert BadInvite();
        bytes32 r = bytes32(sig[0:32]);
        bytes32 s = bytes32(sig[32:64]);
        uint8 v = uint8(sig[64]);
        signer = ecrecover(keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", digest)), v, r, s);
        if (signer == address(0)) revert BadInvite();
    }
}
