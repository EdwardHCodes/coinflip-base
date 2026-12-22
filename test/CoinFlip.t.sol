// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {CoinFlip, IERC20} from "../contracts/CoinFlip.sol";
import {PlayDollar} from "../contracts/PlayDollar.sol";

interface Vm {
    function addr(uint256 key) external returns (address);
    function sign(uint256 key, bytes32 digest) external returns (uint8 v, bytes32 r, bytes32 s);
    function prank(address sender) external;
    function startPrank(address sender) external;
    function stopPrank() external;
    function warp(uint256 time) external;
    function deal(address who, uint256 amount) external;
    function chainId(uint256 id) external;
    function expectRevert(bytes4 selector) external;
}

Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

abstract contract Base {
    uint256 constant STAKE = 1e6;
    uint256 constant INVITE_KEY = 0xA11CE;
    address alice = address(0xA1);
    address bob = address(0xB0);
    PlayDollar dollar;
    CoinFlip game;

    function _deploy() internal {
        dollar = new PlayDollar();
        game = new CoinFlip(IERC20(address(dollar)), STAKE);
        _fund(alice);
        _fund(bob);
    }

    function _fund(address who) internal {
        vm.startPrank(who);
        dollar.faucet();
        dollar.approve(address(game), type(uint256).max);
        vm.stopPrank();
    }

    function _create(bytes32 secret) internal returns (uint256 id) {
        bytes32 c = game.commitmentOf(secret, alice);
        address invite = vm.addr(INVITE_KEY);
        vm.prank(alice);
        id = game.create(c, invite);
    }

    function _sig(uint256 key, uint256 id, address joiner) internal returns (bytes memory) {
        bytes32 h =
            keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", game.inviteDigest(id, joiner)));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, h);
        return abi.encodePacked(r, s, v);
    }

    function _join(uint256 id, bytes32 random) internal {
        bytes memory sig = _sig(INVITE_KEY, id, bob);
        vm.prank(bob);
        game.join(id, random, sig);
    }
}

contract CoinFlipTest is Base {
    function setUp() public {
        _deploy();
    }

    function testFuzz_winnerTakesWholePot(bytes32 secret, bytes32 random) public {
        uint256 id = _create(secret);
        _join(id, random);
        require(dollar.balanceOf(address(game)) == 2 * STAKE, "pot");
        game.reveal(id, secret);

        bool aliceWon = game.creatorWins(id, secret, random);
        require(game.getMatch(id).winner == (aliceWon ? alice : bob), "winner");
        require(dollar.balanceOf(alice) == (aliceWon ? 21e6 : 19e6), "alice");
        require(dollar.balanceOf(bob) == (aliceWon ? 19e6 : 21e6), "bob");
        require(dollar.balanceOf(address(game)) == 0, "empty");
    }

    function test_flipIsAboutEven() public view {
        uint256 wins;
        for (uint256 i; i < 10_000; ++i) {
            if (game.creatorWins(i, keccak256(abi.encode("s", i)), keccak256(abi.encode("r", i)))) ++wins;
        }
        // Six standard deviations either side of 5,000.
        require(wins > 4_700 && wins < 5_300, "biased");
    }

    function test_eitherPlayersNumberChangesTheResult() public view {
        bool sawSecretMatter;
        bool sawRandomMatter;
        bool base = game.creatorWins(1, bytes32(0), bytes32(0));
        for (uint256 i = 1; i < 64; ++i) {
            if (game.creatorWins(1, bytes32(i), bytes32(0)) != base) sawSecretMatter = true;
            if (game.creatorWins(1, bytes32(0), bytes32(i)) != base) sawRandomMatter = true;
        }
        require(sawSecretMatter && sawRandomMatter, "ignored input");
    }

    function test_wrongSecretRejected() public {
        uint256 id = _create("s");
        _join(id, "r");
        vm.expectRevert(CoinFlip.BadSecret.selector);
        game.reveal(id, "other");
    }

    function test_cannotRevealBeforeJoinOrTwice() public {
        uint256 id = _create("s");
        vm.expectRevert(CoinFlip.WrongStatus.selector);
        game.reveal(id, "s");
        _join(id, "r");
        game.reveal(id, "s");
        vm.expectRevert(CoinFlip.WrongStatus.selector);
        game.reveal(id, "s");
        vm.warp(block.timestamp + 1 days);
        vm.expectRevert(CoinFlip.WrongStatus.selector);
        game.claimTimeout(id);
    }

    function test_reusedSecretRejected() public {
        _create("s");
        bytes32 c = game.commitmentOf("s", alice);
        vm.expectRevert(CoinFlip.CommitmentReused.selector);
        vm.prank(alice);
        game.create(c, address(1));
    }

    function test_onlyInvitedPlayerCanJoin() public {
        uint256 id = _create("s");
        bytes memory forged = _sig(0xBAD, id, bob);
        vm.expectRevert(CoinFlip.BadInvite.selector);
        vm.prank(bob);
        game.join(id, "r", forged);

        // Bob's signature copied by somebody watching the network.
        address thief = address(0xBAD);
        _fund(thief);
        bytes memory bobs = _sig(INVITE_KEY, id, bob);
        vm.expectRevert(CoinFlip.BadInvite.selector);
        vm.prank(thief);
        game.join(id, "r", bobs);

        // Invite for one match does not open another.
        uint256 id2 = _create("s2");
        vm.expectRevert(CoinFlip.BadInvite.selector);
        vm.prank(bob);
        game.join(id2, "r", bobs);

        vm.expectRevert(CoinFlip.BadInvite.selector);
        vm.prank(bob);
        game.join(id, "r", hex"00");
    }

    function test_cannotJoinOwnMatchOrTwice() public {
        uint256 id = _create("s");
        bytes memory own = _sig(INVITE_KEY, id, alice);
        vm.expectRevert(CoinFlip.CannotJoinOwnMatch.selector);
        vm.prank(alice);
        game.join(id, "r", own);

        _join(id, "r");
        bytes memory sig = _sig(INVITE_KEY, id, bob);
        vm.expectRevert(CoinFlip.WrongStatus.selector);
        vm.prank(bob);
        game.join(id, "r2", sig);
    }

    function test_silentCreatorForfeits() public {
        uint256 id = _create("s");
        _join(id, "r");
        uint256 deadline = game.getMatch(id).revealDeadline;

        vm.warp(deadline);
        vm.expectRevert(CoinFlip.RevealWindowOpen.selector);
        game.claimTimeout(id);

        vm.warp(deadline + 1);
        vm.expectRevert(CoinFlip.RevealWindowClosed.selector);
        game.reveal(id, "s");
        game.claimTimeout(id);
        require(dollar.balanceOf(bob) == 21e6, "bob paid");
    }

    function test_revealWorksAtTheDeadline() public {
        uint256 id = _create("s");
        _join(id, "r");
        vm.warp(game.getMatch(id).revealDeadline);
        game.reveal(id, "s");
    }

    function test_cancelOnlyByCreatorBeforeJoin() public {
        uint256 id = _create("s");
        vm.expectRevert(CoinFlip.NotCreator.selector);
        vm.prank(bob);
        game.cancel(id);

        vm.prank(alice);
        game.cancel(id);
        require(dollar.balanceOf(alice) == 20e6, "refund");
        vm.expectRevert(CoinFlip.WrongStatus.selector);
        vm.prank(alice);
        game.cancel(id);

        uint256 id2 = _create("s2");
        _join(id2, "r");
        vm.expectRevert(CoinFlip.WrongStatus.selector);
        vm.prank(alice);
        game.cancel(id2);
    }

    function test_cannotPlayWithoutMoney() public {
        address broke = address(0xDEAD);
        vm.startPrank(broke);
        dollar.approve(address(game), STAKE);
        vm.expectRevert(PlayDollar.InsufficientBalance.selector);
        game.create("c", address(1));
        vm.stopPrank();
    }

    function test_gasGiftReachesInviteKey() public {
        address invite = vm.addr(INVITE_KEY);
        vm.deal(alice, 1 ether);
        vm.prank(alice);
        game.create{value: 5 gwei}("c", invite);
        require(invite.balance == 5 gwei && address(game).balance == 0, "gift");
    }

    function test_refusesToDeployOnMainnet() public {
        vm.chainId(8453);
        vm.expectRevert(CoinFlip.TestnetOnly.selector);
        new CoinFlip(IERC20(address(dollar)), STAKE);
    }
}

/// Plays random moves; the invariant below checks the books after every one.
contract Player is Base {
    uint256 public owed;
    uint256 nonce;

    constructor() {
        _deploy();
    }

    function gameBalance() external view returns (uint256) {
        return dollar.balanceOf(address(game));
    }

    function create() external {
        vm.prank(alice);
        dollar.faucet();
        _create(bytes32(++nonce));
        owed += STAKE;
    }

    function join(uint256 id) external {
        id = _pick(id);
        if (id == 0 || game.getMatch(id).status != CoinFlip.Status.Open) return;
        vm.prank(bob);
        dollar.faucet();
        _join(id, keccak256(abi.encode(id)));
        owed += STAKE;
    }

    function reveal(uint256 id) external {
        id = _pick(id);
        // Match n was created with secret n.
        try game.reveal(id, bytes32(id)) {
            owed -= 2 * STAKE;
        } catch {}
    }

    function cancel(uint256 id) external {
        id = _pick(id);
        vm.prank(alice);
        try game.cancel(id) {
            owed -= STAKE;
        } catch {}
    }

    function timeout(uint256 id, uint16 wait) external {
        id = _pick(id);
        vm.warp(block.timestamp + wait);
        try game.claimTimeout(id) {
            owed -= 2 * STAKE;
        } catch {}
    }

    function _pick(uint256 seed) internal view returns (uint256) {
        uint256 n = game.matchCount();
        return n == 0 ? 0 : seed % n + 1;
    }
}

contract CoinFlipInvariant {
    Player player;

    function setUp() public {
        player = new Player();
    }

    function targetContracts() public view returns (address[] memory t) {
        t = new address[](1);
        t[0] = address(player);
    }

    function invariant_gameHoldsExactlyWhatItOwes() public view {
        require(player.gameBalance() == player.owed(), "insolvent");
    }
}
