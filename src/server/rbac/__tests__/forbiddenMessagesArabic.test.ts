import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { PERMISSIONS } from '../permissions.js';

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== '__tests__') walk(p, out); }
    else if (p.endsWith('.ts')) out.push(p);
  }
  return out;
}

const root = path.resolve('src/server');
const files = walk(root).filter((f) => !f.endsWith(`${path.sep}http${path.sep}errors.ts`));
const permTokens = new Set<string>();
for (const [k, v] of Object.entries(PERMISSIONS)) { permTokens.add(k); permTokens.add(String(v)); }

// Text of one thrown Forbidden/Unauthorized error: from "new XError(" to the closing ");" (max 400 chars).
function thrownMessages(src: string): { line: number; text: string }[] {
  const out: { line: number; text: string }[] = [];
  const re = /new (?:Forbidden|Unauthorized)Error\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const rest = src.slice(m.index + m[0].length, m.index + m[0].length + 400);
    const end = rest.search(/\)\s*;/);
    out.push({ line: src.slice(0, m.index).split('\n').length, text: end === -1 ? rest : rest.slice(0, end) });
  }
  return out;
}

// 403 responses written directly (res.status(403).json({...})).
function directBodies(src: string): { line: number; text: string }[] {
  const out: { line: number; text: string }[] = [];
  const re = /status\(403\)\s*\.json\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const rest = src.slice(m.index + m[0].length, m.index + m[0].length + 500);
    const end = rest.search(/\}\s*\)/);
    out.push({ line: src.slice(0, m.index).split('\n').length, text: end === -1 ? rest : rest.slice(0, end) });
  }
  return out;
}

function messagePart(body: string): string {
  // Keep only message-like string values: drop error/code fields which are machine identifiers.
  return body.split('\n').filter((l) => !/^\s*(error|code)\s*:/.test(l)).join('\n');
}

function problems(text: string): string[] {
  const p: string[] = [];
  if (text.trim() === '') p.push('default (English) message');
  // interpolations: flag any that mention a permission, then strip them
  for (const x of text.matchAll(/\$\{([^}]*)\}/g)) if (/permission|perm\b|PERMISSIONS/i.test(x[1])) p.push(`interpolated permission: ${x[1]}`);
  const literal = text.replace(/\$\{[^}]*\}/g, '');
  for (const t of permTokens) if (new RegExp(`(^|[^A-Za-z0-9_])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^A-Za-z0-9_]|$)`).test(literal)) p.push(`permission code: ${t}`);
  if (/[A-Za-z]{3,}/.test(literal.replace(/'[^']*'\s*,?\s*$/, (s) => s)) && !/[\u0600-\u06FF]/.test(literal)) p.push('English-only message');
  return p;
}

describe('every 403/401 thrown message is Arabic and names no permission', () => {
  it('Forbidden/Unauthorized errors thrown in src/server', () => {
    const offenders: string[] = [];
    for (const f of files) {
      const src = fs.readFileSync(f, 'utf8');
      for (const t of thrownMessages(src)) {
        const pr = problems(t.text);
        if (pr.length) offenders.push(`${path.relative(process.cwd(), f)}:${t.line} ${pr.join(', ')}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('403 JSON bodies written directly carry an Arabic message and no permission name', () => {
    const offenders: string[] = [];
    for (const f of files) {
      const src = fs.readFileSync(f, 'utf8');
      for (const b of directBodies(src)) {
        const text = messagePart(b.text);
        const msg = /message\s*:/.test(text) ? text : '';
        const pr = problems(msg);
        if (pr.length) offenders.push(`${path.relative(process.cwd(), f)}:${b.line} ${pr.join(', ')}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the checker itself flags a literal, an interpolated and a default message', () => {
    expect(problems("'Missing USER_WRITE permission'").length).toBeGreaterThan(0);
    expect(problems('`ليس لديك ${permission}`').length).toBeGreaterThan(0);
    expect(problems('').length).toBeGreaterThan(0);
    expect(problems("'ليس لديك صلاحية'")).toEqual([]);
  });
});
