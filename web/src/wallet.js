import { createWalletClient, encodeFunctionData, numberToHex, parseAbi } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { chain, chainId, game, gameAbi, local, pub, readToken, STAKE, token, tokenAbi, transport } from './chain.js';
import { load, save } from './store.js';

const ALLOWANCE = 20n * STAKE;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Gas limits are fixed instead of estimated: public RPC nodes can lag a block
// behind each other, which makes estimates fail right after an approval.
const GAS = { faucet: 120_000n, approve: 80_000n, create: 400_000n, join: 250_000n, reveal: 180_000n, claimTimeout: 150_000n, cancel: 120_000n };
const SWEEP_GAS = 60_000n;
/** Enough for a new friend to get play money, approve it, join and play on. */
const GIFT_GAS = 900_000n;

let smartProvider;
export const kind = () => load('walletKind');

async function smart() {
  if (!smartProvider) {
    const { createBaseAccountSDK } = await import('@base-org/account');
    smartProvider = createBaseAccountSDK({
      appName: 'Coin flip (test)',
      appChainIds: [chainId],
      preference: { telemetry: false },
    }).getProvider();
  }
  return smartProvider;
}

function testAccount() {
  let key = load('testKey');
  if (!key) save('testKey', (key = generatePrivateKey()));
  return privateKeyToAccount(key);
}

// ---------- the player's own wallet (browser extension or wallet app) ----------

const announced = new Map();
window.addEventListener('eip6963:announceProvider', ({ detail }) => announced.set(detail.info.rdns, detail));
window.dispatchEvent(new Event('eip6963:requestProvider'));

/** Wallets this browser offers, as [{ id, name }]. */
export function ownWallets() {
  if (announced.size) return [...announced.values()].map(({ info }) => ({ id: info.rdns, name: info.name }));
  return window.ethereum ? [{ id: 'injected', name: 'My wallet' }] : [];
}

async function own(id = load('ownWallet')) {
  // Wallets can take a moment to appear after the page loads.
  for (let i = 0; i < 20; i++) {
    const provider = announced.get(id)?.provider ?? (id === 'injected' ? window.ethereum : undefined);
    if (provider) return provider;
    await wait(100);
  }
  throw new Error('Your wallet is not available in this browser. Open the game where you connected it.');
}

/** Never lets a transaction through on any other network, such as real Base. */
async function requireTestnet(provider) {
  const want = numberToHex(chainId);
  const on = async () => Number(await provider.request({ method: 'eth_chainId' })) === chainId;
  if (await on()) return;
  try {
    await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: want }] });
  } catch (error) {
    if (error.code === 4001) throw new Error(`This game only runs on ${chain.name}. Approve the network switch to play.`);
    await provider.request({
      method: 'wallet_addEthereumChain',
      params: [{
        chainId: want,
        chainName: chain.name,
        nativeCurrency: chain.nativeCurrency,
        rpcUrls: chain.rpcUrls.default.http,
        blockExplorerUrls: chain.blockExplorers ? [chain.blockExplorers.default.url] : undefined,
      }],
    });
    if (!await on()) await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: want }] });
  }
  if (!await on()) throw new Error(`Switch your wallet to ${chain.name}, then try again.`);
}

/** Fetches the smart wallet code early, so the pop-up opens straight from a tap. */
export const preloadSmart = () => smart().catch(() => {});

/** Call from a tap: wallets open a pop-up. `id` picks one of ownWallets(). */
export async function connect(which, id) {
  if (which === 'own') {
    const provider = await own(id);
    const [address] = await provider.request({ method: 'eth_requestAccounts' });
    await requireTestnet(provider);
    save('ownWallet', id);
    save('ownAddress', address);
  }
  if (which === 'smart') {
    const provider = await smart();
    const [address] = await provider.request({ method: 'eth_requestAccounts' });
    save('smartAddress', address);
  }
  save('walletKind', which);
  return address();
}

export function address() {
  if (kind() === 'smart') return load('smartAddress');
  if (kind() === 'own') return load('ownAddress');
  return kind() === 'test' ? testAccount().address : null;
}

export async function gasPrice() {
  const { maxFeePerGas } = await pub.estimateFeesPerGas();
  return maxFeePerGas;
}

export const giftFor = (fee) => fee * GIFT_GAS;

export async function hasGas(units) {
  const [balance, fee] = await Promise.all([pub.getBalance({ address: address() }), gasPrice()]);
  return balance >= fee * units;
}

export const call = {
  game: (functionName, args = [], value = 0n) => ({ to: game, data: encodeFunctionData({ abi: gameAbi, functionName, args }), value, gas: GAS[functionName] }),
  token: (functionName, args = []) => ({ to: token, data: encodeFunctionData({ abi: tokenAbi, functionName, args }), value: 0n, gas: GAS[functionName] }),
};

/** The calls a player needs before staking: play money and permission to stake it. */
export async function stakeSetup() {
  const me = address();
  const [balance, allowance] = await Promise.all([readToken('balanceOf', [me]), readToken('allowance', [me, game])]);
  const calls = [];
  if (balance < STAKE) calls.push(call.token('faucet'));
  // Covers 20 flips, so most of them need one step fewer.
  if (allowance < STAKE) calls.push(call.token('approve', [game, ALLOWANCE]));
  return calls;
}

/** Sends calls in order and returns the logs of the last one's transaction. */
export async function send(calls) {
  if (kind() === 'smart') return sendSmart(calls);
  return kind() === 'own' ? sendOwn(calls) : sendTest(calls);
}

const rejected = () => new Error('The network rejected that step. Please try again.');

async function sendOwn(calls) {
  const provider = await own();
  const from = address();
  let receipt;
  for (const c of calls) {
    const [active] = await provider.request({ method: 'eth_requestAccounts' });
    if (active?.toLowerCase() !== from.toLowerCase()) throw new Error(`Switch your wallet back to the account ${from}, then try again.`);
    await requireTestnet(provider);
    const hash = await provider.request({
      method: 'eth_sendTransaction',
      params: [{ from, to: c.to, data: c.data, value: numberToHex(c.value), gas: numberToHex(c.gas), chainId: numberToHex(chainId) }],
    });
    receipt = await pub.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw rejected();
  }
  return receipt.logs;
}

async function sendTest(calls) {
  const account = testAccount();
  const wallet = createWalletClient({ account, chain, transport });
  let nonce = await pub.getTransactionCount({ address: account.address, blockTag: 'pending' });
  let receipt;
  for (const c of calls) {
    const hash = await wallet.sendTransaction({ ...c, nonce: nonce++ });
    receipt = await pub.waitForTransactionReceipt({ hash });
    if (receipt.status !== 'success') throw rejected();
  }
  return receipt.logs;
}

async function sendSmart(calls) {
  const provider = await smart();
  const result = await provider.request({
    method: 'wallet_sendCalls',
    params: [{
      version: '2.0.0',
      from: address(),
      chainId: numberToHex(chainId),
      atomicRequired: true,
      calls: calls.map((c) => ({ to: c.to, data: c.data, value: numberToHex(c.value) })),
    }],
  });
  const id = typeof result === 'string' ? result : result.id;
  for (let i = 0; i < 90; i++) {
    const s = await provider.request({ method: 'wallet_getCallsStatus', params: [id] });
    if (s.status >= 200 && s.status < 300) return s.receipts.flatMap((r) => r.logs);
    if (s.status >= 400) throw rejected();
    await wait(1000);
  }
  throw new Error('That is taking too long. Reload the page to check on it.');
}

/** Moves the test ETH held by a one-time key (from a QR code) to `to`. */
export async function sweep(key, to) {
  const from = privateKeyToAccount(key);
  const [balance, fee] = await Promise.all([pub.getBalance({ address: from.address }), gasPrice()]);
  let reserve = fee * SWEEP_GAS;
  if (!local) {
    // Base also charges for posting data to Ethereum; keep double the estimate.
    reserve += 2n * await pub.readContract({
      address: '0x420000000000000000000000000000000000000F',
      abi: parseAbi(['function getL1FeeUpperBound(uint256) view returns (uint256)']),
      functionName: 'getL1FeeUpperBound',
      args: [200n],
    });
  }
  if (balance <= reserve) return false;
  const wallet = createWalletClient({ account: from, chain, transport });
  const hash = await wallet.sendTransaction({ to, value: balance - reserve, gas: SWEEP_GAS, maxFeePerGas: fee });
  await pub.waitForTransactionReceipt({ hash });
  return true;
}
