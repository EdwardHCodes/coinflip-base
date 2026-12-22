// Plays the real web app on two simulated phones against a local chain.
// Needs Chrome: set CHROME to its path if it is not /usr/bin/google-chrome.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import jsQR from 'jsqr';
import { chromium, devices } from 'playwright-core';

const RPC = 'http://127.0.0.1:8545';
const KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'; // anvil's public test key
const shots = process.env.SHOTS;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'coinflip-'));
process.env.DEPLOYMENT_FILE = path.join(dir, 'deployment.json');

const anvil = spawn('node', ['node_modules/@foundry-rs/anvil/bin.mjs', '--silent', '--block-time', '1'], { stdio: 'inherit' });
const rpc = async (method, params = []) => (await (await fetch(RPC, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
})).json()).result;
for (let i = 0; ; i++) {
  try { await rpc('eth_chainId'); break; } catch (e) { if (i > 50) throw e; await new Promise((r) => setTimeout(r, 200)); }
}

const env = { ...process.env, DEPLOYER_KEY: KEY, RPC_URL: RPC };
let server;
let browser;
try {
  console.log(execFileSync('node', ['scripts/deploy.mjs'], { env, encoding: 'utf8' }));
  const { createServer } = await import('vite');
  server = await createServer({ server: { port: 5199 }, logLevel: 'warn' });
  await server.listen();
  const site = 'http://localhost:5199/';
  const starter = execFileSync('node', ['scripts/starter.mjs', site, '0.05'], { env, encoding: 'utf8' }).trim();

  browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const phone = async (name) => {
    const page = await (await browser.newContext({ ...devices['iPhone 13'], defaultBrowserType: undefined })).newPage();
    page.on('pageerror', (e) => console.log(`[${name}]`, e));
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && console.log(`[${name}]`, m.text()));
    page.tap2 = (label) => page.getByRole('button', { name: label }).click({ timeout: 12_000 });
    page.sees = (text) => page.getByText(text).first().waitFor({ timeout: 12_000 });
    page.shot = (n) => shots && page.screenshot({ path: path.join(shots, `${n}.png`), fullPage: true });
    return page;
  };
  const readQr = async (page) => {
    await page.sees('Have your friend scan this');
    const { data, width, height } = await page.locator('canvas').evaluate((c) => {
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height);
      return { data: [...d.data], width: c.width, height: c.height };
    });
    return jsQR(new Uint8ClampedArray(data), width, height).data;
  };
  const money = async (page) => {
    await page.getByText(/^\$\d+\.\d\d play money$/).waitFor({ timeout: 10_000 });
    return Number((await page.getByText(/^\$\d+\.\d\d play money$/).textContent()).match(/[\d.]+/)[0]);
  };

  const ann = await phone('ann');
  const ben = await phone('ben');

  // Ann opens the starter link. Ben starts with nothing at all.
  await ann.goto(starter);
  await ann.sees('Flip a coin for a dollar');
  assert.equal(new URL(ann.url()).hash, '', 'key must leave the address bar');
  await ann.shot('1-welcome');
  await ann.tap2('Play with a test wallet');
  await ann.tap2('Start a flip');
  const link = await readQr(ann);
  await ann.shot('2-qr');

  await ben.goto(link);
  await ben.sees('You are invited to a coin flip');
  await ben.tap2('Play with a test wallet');
  await ben.sees('Join this flip?');
  await ben.shot('3-join');
  await ben.tap2('Join for $1');
  await ben.sees('Waiting for your friend to flip');
  await ben.shot('4-waiting');

  // A reload in the middle must not lose the secret.
  await ann.reload();
  await ann.sees('Your friend is in');
  await ann.shot('5-flip');
  await ann.tap2('Flip the coin');
  const over = /You won the \$2|You lost this one/;
  await Promise.all([ann.sees(over), ben.sees(over)]);
  await ann.shot('6-result-ann');
  await ben.shot('6-result-ben');
  const totals = [await money(ann), await money(ben)];
  assert.deepEqual([...totals].sort(), [19, 21]);
  console.log('flip settled', totals);

  // Cancel returns the stake.
  await ann.tap2('Play again');
  await ann.tap2('Start a flip');
  const dead = await readQr(ann);
  await ann.tap2('Cancel and get my $1 back');
  await ann.sees('Flip cancelled');
  assert.equal(await money(ann), totals[0]);
  await ben.goto(dead);
  await ben.sees('This flip is no longer open');
  await ben.tap2('Back to start');
  console.log('cancel refunded');

  // Ben starts one with the ETH left over from his invite, then goes silent.
  await ben.tap2('Start a flip');
  await ben.waitForTimeout(500);
  const next = await Promise.race([readQr(ben), ben.sees('You need a little test ETH').then(() => null)]);
  if (!next) {
    console.log('ben needs gas to host, as expected with a small gift; topping up');
    const me = await ben.locator('.wallet code').textContent();
    await rpc('anvil_setBalance', [me, '0x16345785d8a0000']);
    await ben.tap2('I have some now');
    await ben.tap2('Start a flip');
  }
  const last = next || await readQr(ben);
  await ann.goto(last);
  await ann.tap2('Join for $1');
  await ann.sees('Waiting for your friend to flip');
  await rpc('evm_increaseTime', [700]);
  await rpc('evm_mine');
  await ann.clock.setSystemTime(Date.now() + 700_000);
  await ann.tap2('Take the $2');
  await ann.sees('You won the $2');
  assert.equal(await money(ann), totals[0] + 1);
  console.log('silent starter forfeited');
  // Cat plays from her own wallet, which starts out on Ethereum mainnet.
  const cat = await phone('cat');
  await cat.addInitScript((url) => {
    let chain = '0x1';
    window.sent = [];
    window.ethereum = {
      async request({ method, params = [] }) {
        if (method === 'eth_chainId') return chain;
        if (method === 'wallet_switchEthereumChain') { chain = params[0].chainId; return null; }
        if (method === 'eth_requestAccounts') method = 'eth_accounts';
        if (method === 'eth_sendTransaction') window.sent.push(chain);
        const r = await (await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
        if (r.error) throw new Error(r.error.message);
        return r.result;
      },
    };
  }, RPC);
  await cat.goto(site);
  await cat.tap2('Use my own wallet');
  await cat.sees('Your wallet');
  await cat.tap2('Start a flip');
  await ben.goto(await readQr(cat));
  await ben.reload();
  await ben.tap2('Join for $1');
  await cat.tap2('Flip the coin');
  await Promise.all([cat.sees(over), ben.sees(over)]);
  assert.deepEqual(await cat.evaluate(() => window.sent), Array(4).fill('0x7a69'), 'only ever sends on the test chain');
  await cat.tap2('Play again');
  await cat.tap2('Change wallet');
  await cat.sees('Play with a test wallet');
  console.log('own wallet played');
  console.log('PASS');
} catch (error) {
  for (const c of browser?.contexts() ?? []) for (const page of c.pages()) console.log('SCREEN:', await page.locator('main').innerText());
  throw error;
} finally {
  await browser?.close();
  await server?.close();
  anvil.kill();
}
