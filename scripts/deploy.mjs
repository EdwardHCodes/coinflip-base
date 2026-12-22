// Deploys PlayDollar and CoinFlip, then records the addresses for the web app.
//   DEPLOYER_KEY=0x... node scripts/deploy.mjs            -> Base Sepolia
//   DEPLOYER_KEY=0x... RPC_URL=http://127.0.0.1:8545 ...  -> local anvil
import fs from 'node:fs';
import { createPublicClient, createWalletClient, defineChain, formatEther, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';

const STAKE = 1_000_000n; // $1 at 6 decimals
const rpc = process.env.RPC_URL || 'https://sepolia.base.org';
const key = process.env.DEPLOYER_KEY;
if (!key) throw new Error('Set DEPLOYER_KEY to a throwaway testnet key.');

const chainId = await createPublicClient({ transport: http(rpc) }).getChainId();
if (![84532, 31337].includes(chainId)) throw new Error(`Refusing chain ${chainId}: testnet only.`);
const chain = chainId === 84532
  ? baseSepolia
  : defineChain({ ...baseSepolia, id: 31337, name: 'Local', contracts: {}, fees: undefined, serializers: undefined, formatters: undefined });

const account = privateKeyToAccount(key.trim());
const pub = createPublicClient({ chain, transport: http(rpc) });
const wallet = createWalletClient({ account, chain, transport: http(rpc) });
console.log(`Deployer ${account.address}: ${formatEther(await pub.getBalance(account))} test ETH on ${chain.name}`);

async function deploy(name, args = []) {
  const { abi, bytecode } = JSON.parse(fs.readFileSync(`out/${name}.sol/${name}.json`));
  const hash = await wallet.deployContract({ abi, bytecode: bytecode.object, args });
  const receipt = await pub.waitForTransactionReceipt({ hash, confirmations: chainId === 84532 ? 2 : 1 });
  if (receipt.status !== 'success') throw new Error(`${name} deployment failed: ${hash}`);
  console.log(`${name} ${receipt.contractAddress}`);
  return receipt.contractAddress;
}

const token = await deploy('PlayDollar');
const game = await deploy('CoinFlip', [token, STAKE]);
const file = process.env.DEPLOYMENT_FILE || 'web/src/deployment.json';
fs.writeFileSync(file, `${JSON.stringify({ chainId, token, game }, null, 2)}\n`);
console.log(`Wrote ${file}`);
