// Copies the compiled ABIs into the web app. Run after `forge build`.
import fs from 'node:fs';
const abi = (n) => JSON.parse(fs.readFileSync(`out/${n}.sol/${n}.json`)).abi;
fs.writeFileSync('web/src/abi.json', `${JSON.stringify({ token: abi('PlayDollar'), game: abi('CoinFlip') })}\n`);
