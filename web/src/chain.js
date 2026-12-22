import { createPublicClient, defineChain, fallback, http } from 'viem';
import { baseSepolia } from 'viem/chains';
import abi from './abi.json';
import deployment from './deployment.json';

export const { chainId, token, game } = deployment;
export const local = chainId === 31337;
export const chain = local
  ? defineChain({ id: 31337, name: 'Local', nativeCurrency: baseSepolia.nativeCurrency, rpcUrls: { default: { http: ['http://127.0.0.1:8545'] } } })
  : baseSepolia;
export const transport = local
  ? http()
  : fallback([http('https://sepolia.base.org'), http('https://base-sepolia-rpc.publicnode.com')]);
export const pub = createPublicClient({ chain, transport, pollingInterval: 1000 });
export const tokenAbi = abi.token;
export const gameAbi = abi.game;
export const STAKE = 1_000_000n;
export const Status = { None: 0, Open: 1, Joined: 2, Settled: 3, Cancelled: 4 };

export const readGame = (functionName, args = []) =>
  pub.readContract({ address: game, abi: gameAbi, functionName, args });
export const readToken = (functionName, args = []) =>
  pub.readContract({ address: token, abi: tokenAbi, functionName, args });
