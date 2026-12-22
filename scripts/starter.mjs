// Makes a starter link: a one-time key holding a little test ETH. Whoever opens
// it first gets the ETH in their game wallet, which covers network fees.
//   DEPLOYER_KEY=0x... node scripts/starter.mjs https://site/ [amount in ETH]
import { createPublicClient, createWalletClient, http, parseEther } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';

const [site, amount = '0.00005'] = process.argv.slice(2);
if (!site || !process.env.DEPLOYER_KEY) throw new Error('Usage: DEPLOYER_KEY=0x... node scripts/starter.mjs <site url> [eth]');
const rpc = process.env.RPC_URL || 'https://sepolia.base.org';
const pub = createPublicClient({ transport: http(rpc) });
const id = await pub.getChainId();
if (![84532, 31337].includes(id)) throw new Error(`Refusing chain ${id}: testnet only.`);
const chain = { ...baseSepolia, id };
const key = generatePrivateKey();
const wallet = createWalletClient({ account: privateKeyToAccount(process.env.DEPLOYER_KEY.trim()), chain, transport: http(rpc) });
const hash = await wallet.sendTransaction({ to: privateKeyToAccount(key).address, value: parseEther(amount) });
await pub.waitForTransactionReceipt({ hash });
console.log(`${site}#gas=${key.slice(2)}`);
