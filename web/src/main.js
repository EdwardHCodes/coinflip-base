import QRCode from 'qrcode';
import { bytesToHex, encodeAbiParameters, keccak256, parseEventLogs } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { chainId, game, gameAbi, local, readGame, readToken, Status } from './chain.js';
import { address, call, connect, gasPrice, giftFor, hasGas, kind, ownWallets, preloadSmart, send, stakeSetup, sweep } from './wallet.js';
import { drop, load, save } from './store.js';
import { scan } from './scan.js';

const app = document.querySelector('#app');
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const random32 = () => bytesToHex(crypto.getRandomValues(new Uint8Array(32)));

// ---------- tiny view helpers ----------

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null));
  return node;
}
const p = (text, className = '') => el('p', { className }, text);
const h1 = (text) => el('h1', {}, text);
const coin = (label, motion = '') => el('div', { className: `coin ${motion}`, ariaHidden: 'true' }, label);

function button(label, className, action) {
  const b = el('button', { className, type: 'button' }, label);
  b.onclick = () => run(action);
  return b;
}

let screen = 0; // Bumped on every screen change, so stale polls stop drawing.
function show(...nodes) {
  screen++;
  app.replaceChildren(...nodes.filter(Boolean), walletBox());
  return screen;
}

function working(text) {
  return show(coin('$1', 'spin'), p(text, 'big'), p(kind() === 'own' ? 'Approve each step in your wallet. The first flip has up to three. Keep this page open.' : 'This usually takes a few seconds. Keep this page open.', 'muted'));
}

async function run(action) {
  try {
    await action();
  } catch (error) {
    console.error(error);
    const why = error.shortMessage || error.message || 'Something went wrong.';
    show(h1('That did not work'), p(why, 'error'), button('Try again', 'primary', resume));
  }
}

function walletBox() {
  const me = address();
  if (!me) return el('div');
  const money = el('span', {}, '…');
  readToken('balanceOf', [me]).then((b) => { money.textContent = `$${(Number(b) / 1e6).toFixed(2)} play money`; }, () => {});
  return el('div', { className: 'wallet muted' },
    el('div', { className: 'row' }, el('span', {}, { smart: 'Smart Wallet', own: 'Your wallet', test: 'Test wallet' }[kind()]), money),
    el('code', {}, me));
}

// ---------- links carried by the QR codes ----------
// #j=<match id>.<one-time key>   join a match
// #gas=<one-time key>            starter link holding a little test ETH
// They sit after the #, which browsers never send to the web server.

function parseLink(text) {
  const hash = text.slice(text.indexOf('#') + 1);
  const join = hash.match(/^j=(\d{1,18})\.([0-9a-f]{64})$/);
  if (join) return { join: { id: join[1], key: `0x${join[2]}` } };
  const gas = hash.match(/^gas=([0-9a-f]{64})$/);
  if (gas) return { gas: `0x${gas[1]}` };
  return null;
}

function takeLink(link) {
  if (link?.join) save('invite', link.join);
  if (link?.gas) save('starter', link.gas);
}

const joinUrl = ({ id, inviteKey }) => `${location.origin}${location.pathname}#j=${id}.${inviteKey.slice(2)}`;

// ---------- screens ----------

async function resume() {
  if (!game) return show(h1('Not deployed yet'), p('The contract has no address yet. Run the deploy script first.'));
  if (!local && (!kind() || kind() === 'smart')) preloadSmart();
  if (!address()) return welcome();

  const starter = load('starter');
  if (starter) {
    working('Adding test ETH for network fees');
    await sweep(starter, address());
    drop('starter');
  }

  const draft = load('draft');
  if (draft) await recoverDraft(draft);
  const match = load('match');
  if (match) return play(match);
  const invite = load('invite');
  if (invite) return invited(invite);
  home();
}

const pick = (which, id) => async () => {
  await connect(which, id);
  await resume();
};

async function ownWallet() {
  const wallets = ownWallets();
  if (wallets.length === 1) return pick('own', wallets[0].id)();
  if (wallets.length) {
    return show(h1('Which wallet?'), ...wallets.map((w) => button(w.name, '', pick('own', w.id))), button('Back', 'quiet', welcome));
  }
  const invite = load('invite');
  const url = invite ? joinUrl({ id: invite.id, inviteKey: invite.key }) : location.origin + location.pathname;
  const copy = button('Copy the link', 'primary', async () => {
    await navigator.clipboard.writeText(url);
    copy.textContent = 'Copied';
  });
  show(
    h1('Open the game inside your wallet app'),
    p('This browser has no wallet in it. Copy the link, open your wallet app, and paste it into the browser there. On a computer, use the browser that has your wallet extension.'),
    copy,
    button('Back', 'quiet', welcome),
  );
}

function welcome() {
  show(
    coin('$1'),
    h1(load('invite') ? 'You are invited to a coin flip' : 'Flip a coin for a dollar'),
    p('Two people put in $1 of play money each. One coin flip decides who takes the $2.'),
    button('Play with a test wallet', 'primary', pick('test')),
    button('Use my own wallet', '', ownWallet),
    local ? null : button('Use Coinbase Smart Wallet', '', pick('smart')),
    p('The test wallet needs no sign-up. It lives in this browser and is only safe for play money.', 'muted'),
  );
}

function home() {
  show(
    coin('$1'),
    h1('Flip a coin for a dollar'),
    button('Start a flip', 'primary', start),
    button('Scan a friend’s code', '', scanner),
    p('Start on one phone and scan with the other. The phone’s normal camera works too.', 'muted'),
    button('Change wallet', 'quiet', welcome),
  );
}

async function scanner() {
  const video = el('video', { playsInline: true, muted: true });
  const abort = new AbortController();
  show(h1('Point at your friend’s code'), video, button('Back', '', () => { abort.abort(); return resume(); }));
  let link;
  try {
    link = await scan(video, parseLink, abort.signal);
  } catch (error) {
    if (abort.signal.aborted) return;
    throw new Error('The camera is not available. Allow camera access, or scan with the phone’s normal camera.');
  }
  if (abort.signal.aborted) return;
  takeLink(link);
  await resume();
}

function needGas() {
  show(
    h1('You need a little test ETH'),
    p('It pays the network’s fees and has no real value. Ask the person who runs this game for a starter link, or get some from a faucet and send it to this address on Base Sepolia:'),
    el('code', {}, address()),
    el('a', { className: 'button', href: 'https://docs.base.org/base-chain/network-information/network-faucets', target: '_blank', rel: 'noopener' }, 'See the list of faucets'),
    button('I have some now', 'primary', resume),
  );
}

async function start() {
  working('Locking in your secret and your $1');
  const fee = await gasPrice();
  const gift = giftFor(fee);
  if (!await hasGas(1_700_000n)) return needGas();

  const secret = random32();
  const inviteKey = generatePrivateKey();
  const commitment = keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'address' }], [secret, address()]));
  // Saved before sending: without the secret, a joined match is a loss.
  save('draft', { secret, inviteKey, commitment });
  const calls = await stakeSetup();
  calls.push(call.game('create', [commitment, privateKeyToAccount(inviteKey).address], gift));
  let logs;
  try {
    logs = await send(calls);
  } catch (error) {
    // Only forget the secret if the match really does not exist.
    if (!await recoverDraft(load('draft'))) throw error;
    return resume();
  }
  const [created] = parseEventLogs({ abi: gameAbi, eventName: 'Created', logs }).filter((l) => l.args.commitment === commitment);
  save('match', { id: String(created.args.id), role: 'creator', secret, inviteKey });
  drop('draft');
  await resume();
}

/** Finds a match whose id we never saw because the page closed too early. */
async function recoverDraft(draft) {
  if (await readGame('commitmentUsed', [draft.commitment])) {
    const count = await readGame('matchCount');
    for (let id = count; id > 0n && id > count - 200n; id--) {
      if ((await readGame('getMatch', [id])).commitment !== draft.commitment) continue;
      save('match', { id: String(id), role: 'creator', secret: draft.secret, inviteKey: draft.inviteKey });
      drop('draft');
      return true;
    }
  }
  return false;
}

async function invited(invite) {
  const m = await readGame('getMatch', [BigInt(invite.id)]);
  const mine = address().toLowerCase();
  const leave = button('Back to start', 'primary', () => { drop('invite'); return resume(); });
  if (m.joiner.toLowerCase() === mine) {
    save('match', { id: invite.id, role: 'joiner' });
    drop('invite');
    return resume();
  }
  if (m.creator.toLowerCase() === mine) return show(h1('That is your own code'), p('Your friend has to scan it on their phone.'), leave);
  if (m.status !== Status.Open) return show(h1('This flip is no longer open'), p('Ask your friend to start a new one.'), leave);
  show(
    coin('$1'),
    h1('Join this flip?'),
    p(`${short(m.creator)} has put in $1 of play money. Put in $1 too, and one of you takes the $2.`),
    button('Join for $1', 'primary', () => join(invite)),
    button('No thanks', 'quiet', () => { drop('invite'); return resume(); }),
  );
}

async function join(invite) {
  working('Adding your $1');
  const id = BigInt(invite.id);
  if (!await hasGas(500_000n)) await sweep(invite.key, address());
  if (!await hasGas(500_000n)) return needGas();
  const digest = keccak256(encodeAbiParameters(
    [{ type: 'uint256' }, { type: 'address' }, { type: 'uint256' }, { type: 'address' }],
    [BigInt(chainId), game, id, address()],
  ));
  const signature = await privateKeyToAccount(invite.key).signMessage({ message: { raw: digest } });
  const calls = await stakeSetup();
  calls.push(call.game('join', [id, random32(), signature]));
  await send(calls);
  save('match', { id: invite.id, role: 'joiner' });
  drop('invite');
  await resume();
}

/** Watches one match and draws whatever comes next. */
async function play(match) {
  const id = BigInt(match.id);
  let drawn;
  let mine = screen;
  let clock;
  while (mine === screen) {
    let m;
    try {
      m = await readGame('getMatch', [id]);
    } catch (error) {
      console.warn('Could not check the match, retrying', error);
    }
    if (mine !== screen) return;
    if (m) {
      const late = m.status === Status.Joined && Date.now() / 1000 > Number(m.revealDeadline) + 5;
      const view = `${m.status}:${late}`;
      if (view !== drawn) {
        drawn = view;
        clock = el('p', { className: 'muted' });
        mine = await draw(match, m, late, clock);
        if (m.status >= Status.Settled) return;
      }
      if (m.status === Status.Joined && !late) {
        const left = Math.max(0, Number(m.revealDeadline) - Math.floor(Date.now() / 1000));
        const time = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
        clock.textContent = match.role === 'creator'
          ? `Flip within ${time}, or your friend takes the pot.`
          : `If they do not flip within ${time}, you can take the pot.`;
      }
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
}

async function draw(match, m, late, clock) {
  const creator = match.role === 'creator';
  const id = BigInt(match.id);
  const act = (text, name, args) => async () => {
    working(text);
    await send([call.game(name, args)]);
    await resume();
  };

  if (m.status === Status.None || (m.status === Status.Open && !creator)) {
    return show(coin('$1', 'spin'), p('Waiting for the network to catch up', 'big'));
  }
  if (m.status === Status.Open) {
    const canvas = el('canvas', { role: 'img', ariaLabel: 'QR code for your friend to scan' });
    await QRCode.toCanvas(canvas, joinUrl(match), { width: 720, margin: 2, errorCorrectionLevel: 'M' });
    return show(
      h1('Have your friend scan this'),
      el('div', { className: 'qr' }, canvas),
      p('They can use their normal camera. Only show it to the person you are playing.', 'muted'),
      navigator.share ? button('Send the link instead', '', () => navigator.share({ url: joinUrl(match) }).catch(() => {})) : null,
      button('Cancel and get my $1 back', 'quiet', act('Returning your $1', 'cancel', [id])),
    );
  }
  if (m.status === Status.Joined) {
    if (late) {
      return creator
        ? show(h1('Time ran out'), p('You did not flip in time, so your friend can take the pot.'))
        : show(h1('They never flipped'), p('The time limit passed, so the $2 is yours.'), button('Take the $2', 'primary', act('Collecting the $2', 'claimTimeout', [id])));
    }
    return creator
      ? show(coin('$2'), h1('Your friend is in'), button('Flip the coin', 'primary', act('Flipping', 'reveal', [id, match.secret])), clock)
      : show(coin('$2', 'spin'), h1('You are in'), p('Waiting for your friend to flip.'), clock);
  }

  drop('match');
  // Take back the test ETH if the friend did not need it.
  if (match.inviteKey && kind() !== 'smart') sweep(match.inviteKey, address()).catch(() => {});
  if (m.status === Status.Cancelled) {
    return show(h1('Flip cancelled'), p('Your $1 is back in your wallet.'), button('Done', 'primary', resume));
  }
  const won = m.winner.toLowerCase() === address().toLowerCase();
  return show(
    coin(won ? '+$1' : '−$1', 'land'),
    h1(won ? 'You won the $2' : 'You lost this one'),
    p(won ? 'It is already in your wallet.' : 'Your friend took the $2.'),
    button('Play again', 'primary', resume),
    local ? null : el('a', { className: 'muted', href: `https://sepolia.basescan.org/address/${game}`, target: '_blank', rel: 'noopener' }, `Flip #${match.id} on the public record`),
  );
}

function openLink() {
  const link = parseLink(location.hash);
  if (!link) return;
  takeLink(link);
  history.replaceState(null, '', location.pathname + location.search);
}

openLink();
window.addEventListener('hashchange', () => { openLink(); run(resume); });
run(resume);
