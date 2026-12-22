# Coin flip for a dollar

Two people in the same room each stake $1 of play money. One scans the other's
QR code, a smart contract flips a coin, and the winner takes the $2.

**Testnet only.** The contract refuses to deploy anywhere except Base Sepolia
(or a local test chain), the dollars are worthless, and nothing here has been
audited.

## How a flip works

1. **Start.** Ann's phone makes a secret random number and sends only its hash
   to the contract, with her $1. It then shows a QR code.
2. **Join.** Ben scans it. His phone sends $1 and its own random number.
3. **Flip.** Ann taps Flip, which reveals her secret. The contract checks it
   against the hash, mixes both numbers, and pays the winner.

Why nobody can cheat:

- Ann's number is locked in before Ben's exists, and Ben never sees hers.
  A flip is fair as long as either number is random.
- Ann learns the result just before Ben does. If she loses and refuses to
  reveal, Ben can take the whole pot after 10 minutes.
- Only someone who saw the QR code can join. It holds a one-time key that signs
  the joiner's address, so watching the network does not help a stranger.
- A secret can never be used twice.

Ben does not need a second, hidden round because he has nothing to look at when
he picks. That makes this one transaction shorter than a flip where both
players commit and both reveal. Chainlink VRF would also work, but it adds a
fee and an outside service that two people in one room do not need.

Ann could still close her phone and forfeit. Her secret is saved in her browser
before her $1 is sent, so a reload is safe, but clearing the browser's data in
the middle of a flip is not.

## Wallets and network fees

- **Test wallet:** a key stored in the browser. No sign-up, play money only.
- **Your own wallet:** a browser extension, or the browser inside a wallet app.
  The game checks the network before every step and only sends on Base Sepolia.
- **Coinbase Smart Wallet:** signs in with a passkey through the Base Account
  SDK, and combines all the steps of a stake into one approval.

Fees are paid in test ETH. The person who starts a flip attaches a tiny amount
to the QR code, so a new friend needs no faucet. `scripts/starter.mjs` makes a
link that does the same for the first player.

## Commands

Needs Node 22 or newer. `npm install` brings the Solidity tools with it.

```
npm test            contract tests, including fuzz and invariant tests
npm run e2e         plays the web app on two simulated phones (needs Chrome)
npm run dev         runs the web app locally
npm run build       builds the site into dist/
DEPLOYER_KEY=0x... npm run deploy                     deploys to Base Sepolia
DEPLOYER_KEY=0x... node scripts/starter.mjs <site>    makes a starter link
```

Use a throwaway key. Never commit one.

## Before anyone uses real money

This is a prototype, and changing the network is not enough. At minimum:

- Get legal advice. Taking real stakes on a coin flip is gambling in most
  places, and running the site or contract can need a licence.
- Get the contract audited.
- Drop the browser test wallet and approve only the stake.
- Pay out by letting the winner withdraw. USDC can block an address, and a
  blocked winner's pot would be stuck in this version.
