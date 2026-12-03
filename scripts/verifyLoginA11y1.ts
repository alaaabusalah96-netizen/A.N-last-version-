import fs from 'fs';
import { check, summary } from './lib/testkit.js';

/**
 * Login screen accessibility: every visible label must be programmatically tied to its control, each
 * credential field must carry a name and the browser autofill hints, and the error banner must be
 * announced. A placeholder alone is not a label: it disappears as soon as the user types, and a
 * screen reader announces an unnamed edit field.
 */
const FILE = 'src/components/LoginForm.tsx';
const src = fs.readFileSync(FILE, 'utf8');

const labels = src.match(/<label[^>]*>/g) ?? [];
check('LA labels exist on the login form', labels.length >= 2, `found ${labels.length}`);
for (const l of labels) {
  check(`LA label is tied to a control: ${l.slice(0, 70)}`, /htmlFor=/.test(l), 'label has no htmlFor');
}

function inputBlock(marker: string): string {
  const i = src.indexOf(marker);
  if (i < 0) return '';
  const start = src.lastIndexOf('<input', i);
  const j = src.indexOf('/>', i);
  return src.slice(start < 0 ? i : start, j < 0 ? i + 400 : j + 2);
}
const user = inputBlock('placeholder="admin"');
const pass = inputBlock("placeholder=\"••••••••\"");

check('LA username input found', user.length > 0, 'placeholder="admin" not found');
check('LA username input has an id', /id="login-username"/.test(user), user.slice(0, 120));
check('LA username input has a name', /name="username"/.test(user), user.slice(0, 120));
check('LA username input carries autocomplete=username', /autoComplete="username"/.test(user), user.slice(0, 120));

check('LA password input found', pass.length > 0, 'password placeholder not found');
check('LA password input has an id', /id="login-password"/.test(pass), pass.slice(0, 120));
check('LA password input has a name', /name="password"/.test(pass), pass.slice(0, 120));
check('LA password input carries autocomplete=current-password', /autoComplete="current-password"/.test(pass), pass.slice(0, 120));

check('LA labels point at those ids', /htmlFor="login-username"/.test(src) && /htmlFor="login-password"/.test(src), 'htmlFor values do not match the control ids');
check('LA error banner is announced', /role="alert"/.test(src), 'error banner has no role="alert"');
check('LA password visibility toggle has an accessible name', /aria-label=(?:"[^"]+"|\{)/.test(src), 'toggle button has no aria-label');

process.exit(summary().exitCode);
