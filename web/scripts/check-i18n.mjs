// SPDX-License-Identifier: Apache-2.0
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanSourceAst } from './i18n-ast-literals.mjs';
import { identicalValueFindings } from './i18n-locale-identical.mjs';

let ROOT = process.cwd();
try {
  ROOT = realpathSync(fileURLToPath(new URL('..', import.meta.url)));
} catch {
  // Vitest-transformed imports can use non-file URLs; cwd fallback keeps tests import-safe.
}

// Directories scanned: every production source folder that can produce user-visible text (components, lib,
// hooks, api). The I18N_SCAN_DIR override still means "scan exactly that one dir".
const SCAN_DIRS = process.env.I18N_SCAN_DIR
  ? [process.env.I18N_SCAN_DIR]
  : ['components', 'lib', 'hooks', 'api'].map((dir) => join(ROOT, 'src', dir));
const ALLOWLIST_PATH = process.env.I18N_ALLOWLIST_PATH || join(ROOT, 'scripts', 'i18n-allowlist.json');
// Catalogs read by detector K (values still equal to English). I18N_LOCALES_DIR / I18N_SERVER_LOCALES_DIR point
// it at a copy (the negative-control tests); '-' as the server dir skips the server catalog. I18N_SCAN_DIR alone
// means "scan exactly that one source dir", so it turns detector K off unless I18N_LOCALES_DIR is set as well.
const LOCALE_CHECK = Boolean(process.env.I18N_LOCALES_DIR) || !process.env.I18N_SCAN_DIR;
const WEB_LOCALES_DIR = process.env.I18N_LOCALES_DIR || join(ROOT, 'src', 'locales');
const SERVER_LOCALES_DIR = process.env.I18N_SERVER_LOCALES_DIR === '-'
  ? null
  : process.env.I18N_SERVER_LOCALES_DIR || join(ROOT, '..', 'app', 'locales');

// Exact exclusion set — exported so the completeness test reuses it (no drift).
export const SOURCE_EXCLUDE_SUFFIXES = ['.test.ts', '.test.tsx', '.testSupport.ts', '.testSupport.tsx', '.d.ts'];

export function isIgnorable(text) {
  const trimmed = text.trim();
  if (trimmed.length === 0) return true;
  if (!/[A-Za-z]/.test(trimmed)) return true;
  return false;
}

// ---- CLASSIFICATION (the zero-FP source of truth) -----------------------------
// Every slot-gated detector (D/E/E'/F/G/H) routes through isUserFacingCopy. Detection is
// gated on the UI slot NAME (variable / property / attribute), never on the
// prose-likeness of the string alone — that is the precision lever.

// Property/variable names whose STRING values are user-facing UI copy.
const USER_FACING_SLOTS = new Set([
  'label', 'labelopen', 'labelclosed',
  'title', 'header', 'heading',
  'message', 'errormessage',
  'placeholder', 'tooltip', 'description', 'hint',
  'confirmtext',
]);

// Names that look plausibly-UI but hold NON-UI values (deny wins over allow).
const NON_UI_SLOTS = new Set([
  'id', 'key', 'type', 'kind', 'hue', 'color', 'classname',
  'ns', 'value', 'source', 'href', 'src', 'testid', 'datatestid',
  'geometrykind', 'code', 'status', 'event', 'name',
  'body', 'text',
]);

export function isUiSlotName(name) {
  const n = (name || '').toLowerCase();
  if (NON_UI_SLOTS.has(n)) return false;
  return USER_FACING_SLOTS.has(n);
}

function isHexColor(t) {
  return /^#[0-9a-fA-F]{3,8}$/.test(t);
}

function isPathOrUrl(t) {
  return /^[/.]/.test(t)
    || /^https?:\/\//.test(t)
    || /^[a-z][a-z0-9+.-]*:\/\//.test(t)
    || /^\/(?::?[\w-]+\/?)+$/.test(t);
}

function isDottedOrKebabToken(t) {
  return !/\s/.test(t) && /^[A-Za-z0-9]+([._\-/:][A-Za-z0-9]+)+$/.test(t);
}

function isSingleCodeWord(t) {
  return /^[a-z][a-zA-Z0-9]*$/.test(t) || /^[A-Z][A-Z0-9_]+$/.test(t);
}

function isI18nKeyArg(t) {
  return !/\s/.test(t) && /^[a-z][\w]*(\.[a-z][\w]*)+$/.test(t);
}

function isAllLowercaseTokenList(t) {
  return /^[a-z]+( [a-z]+)+$/.test(t);
}

/**
 * The zero-FP source of truth. `text` arrives already unquoted and
 * interpolation-collapsed. context = { kind, propertyName?, strongUiContext? }.
 */
export function isUserFacingCopy(text, context = {}) {
  const t = (text ?? '').trim();
  if (isIgnorable(t)) return false;
  if (context.kind === 'property') {
    if (!isUiSlotName(context.propertyName ?? '')) return false;
  }
  if (isHexColor(t)) return false;
  if (isPathOrUrl(t)) return false;
  if (isI18nKeyArg(t)) return false;
  if (isDottedOrKebabToken(t)) return false;
  if (isSingleCodeWord(t)) return false;
  if (isAllLowercaseTokenList(t)) return false;

  const hasInnerSpace = /\S\s+\S/.test(t);
  const hasSentencePunct = /[.!?:](\s|$)/.test(t);
  const multiCapWords = (t.match(/\b[A-Z][a-z]+/g) || []).length >= 2;
  const singleCapWord = /^[A-Z][a-z]+$/.test(t);

  return hasInnerSpace || hasSentencePunct || multiCapWords
    || (context.strongUiContext === true && singleCapWord);
}

// ---- AMERICAN ENGLISH IN en VALUES ---------------------------------------------
// A British spelling in an en VALUE is user-visible copy that has drifted: the map key reads "colour"
// while the rest of the product reads "color". The detector is a WHOLE-WORD match over the value with
// `{{...}}` interpolation names removed, so:
//   - "analyses" (the valid US plural of analysis) never trips `\banalyse\b`;
//   - "Ticket"/"sticker" never trip `\btick\b`;
//   - `{{metres}}`/`{{kilometres}}` are interpolation names the code reads by name, not copy, and are
//     stripped before the match.
// KEYS are deliberately NOT scanned: `colourAria`, `customColour` and `{{metres}}` are identifiers the
// code reads by name, and renaming one is a code change, not a copy change.
// Operator ruling 2026-11-19: "harmonize on American English for user-facing content, except where we are
// referring to sources that are of British origin". The list covers the en catalogs and the en user guide; a
// British-origin name or title is written in quotes ("Open Government Licence") and quoted text is not checked.
const BRITISH_SPELLING_RE = new RegExp('\\b(' + [
  'colour', 'colours', 'coloured', 'colouring', 'metre', 'metres', 'kilometre', 'kilometres',
  'authorised', 'analyse', 'analysed', 'analysing', 'cancelled', 'cancelling', 'tick',
  'favour', 'favours', 'favourite', 'favourites', 'behaviour', 'behaviours', 'behavioural',
  'organisation', 'organisations', 'organise', 'organised', 'licence', 'licences',
  'centre', 'centres', 'centred', 'catalogue', 'catalogues', 'grey', 'greyed',
  'labelled', 'labelling', 'modelled', 'modelling', 'travelled', 'initialise', 'initialised',
  'normalise', 'normalised', 'recognise', 'recognised', 'summarise', 'summarised',
  'visualise', 'visualised', 'visualisation', 'customise', 'customised', 'optimise', 'optimised',
  'prioritise', 'prioritised', 'utilise', 'utilised', 'programme', 'programmes', 'defence',
  'artefact', 'artefacts', 'whilst',
].join('|') + ')\\b', 'gi');

// A quoted span ("...", “...”) or `code` is a name, a title or an identifier, not running copy.
const QUOTED_OR_CODE_RE = /"[^"\n]*"|“[^”\n]*”|`[^`\n]*`/g;

/** The British-spelling words in one string, lowercased, after removing `{{...}}` interpolation names. */
export function britishSpellingsInText(text) {
  const stripped = String(text ?? '').replace(/\{\{[^{}]*\}\}/g, ' ').replace(QUOTED_OR_CODE_RE, ' ');
  const out = [];
  const re = new RegExp(BRITISH_SPELLING_RE.source, 'gi');
  let match;
  while ((match = re.exec(stripped)) !== null) out.push(match[0].toLowerCase());
  return out;
}

/** Every British spelling in the VALUES of the `*.json` catalogs directly inside `localeDir`. */
export function britishSpellingsInEnValues(localeDir, only = null) {
  const findings = [];
  for (const name of readdirSync(localeDir).sort()) {
    if (!name.endsWith('.json') || (only && !only.includes(name))) continue;
    const parsed = JSON.parse(readFileSync(join(localeDir, name), 'utf-8'));
    const walk = (node, path) => {
      if (typeof node === 'string') {
        for (const word of britishSpellingsInText(node)) findings.push({ file: name, path, word, text: node });
      } else if (node && typeof node === 'object') {
        for (const [key, value] of Object.entries(node)) walk(value, `${path}.${key}`);
      }
    };
    walk(parsed, '');
  }
  return findings;
}

/** Every British spelling in the `*.md` pages directly inside `guideDir` (the en edition; the other editions
 * sit in sub-folders and are not read). Fenced code blocks, inline code and quoted spans are skipped. */
export function britishSpellingsInMarkdown(guideDir) {
  const findings = [];
  for (const name of readdirSync(guideDir).sort()) {
    if (!name.endsWith('.md')) continue;
    let fenced = false;
    readFileSync(join(guideDir, name), 'utf-8').split('\n').forEach((line, i) => {
      if (/^\s*```/.test(line)) { fenced = !fenced; return; }
      if (fenced) return;
      for (const word of britishSpellingsInText(line)) findings.push({ file: name, line: i + 1, word, text: line });
    });
  }
  return findings;
}

// ---- SHARED LITERAL HELPERS (one canonical collapse) ---------------------------

// Replace each ${...} with a single space, collapse whitespace runs, trim.
// Single-level ${...} only; nested-brace residue is deterministic, never throws.
function collapseTemplateHoles(raw) {
  return raw.replace(/\$\{[^}]*\}/g, ' ').replace(/\s+/g, ' ').trim();
}

const STRING_LITERAL_RE = /(['"`])((?:\\.|(?!\1)[^\\])*)\1/g;

// Iterate ALL string/template literals on a line. Inner text is UNquoted; holes
// are NOT yet collapsed.
function extractStringLiterals(line) {
  const re = new RegExp(STRING_LITERAL_RE.source, 'g');
  const out = [];
  let m;
  while ((m = re.exec(line)) !== null) {
    out.push({ quote: m[1], raw: m[2], index: m.index });
  }
  return out;
}

// Blank out literal CONTENT so structural scans (statement terminators) are not
// fooled by punctuation inside copy — notably the `{`/`}` of a `${...}` hole,
// which would otherwise disarm the ternary tracker mid-expression.
function stripStringLiterals(line) {
  return line.replace(new RegExp(STRING_LITERAL_RE.source, 'g'), (_match, quote) => `${quote}${quote}`);
}

function endsWithJsxTagClose(line, standaloneTagCloseHasAnchor = false) {
  const trimmed = line.trim();
  if (!trimmed.endsWith('>')) return false;
  if (trimmed.endsWith('=>')) return false;

  if (trimmed === '<>' || trimmed === '</>') return true;
  if (trimmed === '>' || trimmed === '/>') return standaloneTagCloseHasAnchor;

  const lastLt = trimmed.lastIndexOf('<');
  if (lastLt < 0) return false;

  const beforeLt = lastLt > 0 ? trimmed[lastLt - 1] : '';
  if (beforeLt && /[\w$)\].]/.test(beforeLt)) return false;

  const tail = trimmed.slice(lastLt);
  return /^<\/?[A-Za-z][\w.:-]*[\s\S]*>$/.test(tail);
}

function looksLikeJsxTagStart(line) {
  const trimmed = line.trim();
  const lastLt = trimmed.lastIndexOf('<');
  if (lastLt < 0) return false;

  const beforeLt = lastLt > 0 ? trimmed[lastLt - 1] : '';
  if (beforeLt && /[\w$)\].]/.test(beforeLt)) return false;

  const tail = trimmed.slice(lastLt);
  if (tail === '<>') return true;
  return /^<\/?[A-Za-z][\w.:-]*[\s\S]*$/.test(tail);
}

function hasPriorMultilineJsxTagStart(lines, fromIndex) {
  let seenNonBlank = 0;
  for (let index = fromIndex; index >= 0 && seenNonBlank < 10; index -= 1) {
    const line = lines[index];
    if (line.trim().length === 0) continue;
    seenNonBlank += 1;
    if (looksLikeJsxTagStart(line)) return true;
  }
  return false;
}

function hasInlineJsxAnchor(line) {
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] !== '<') continue;
    const before = i > 0 ? line[i - 1] : '';
    if (before && /[\w$)\].]/.test(before)) continue;

    const after = i + 1 < line.length ? line[i + 1] : '';
    if (after === '>' || after === '/' || /[A-Za-z]/.test(after)) {
      return true;
    }
  }

  // Keep generic-type false-positive guard, but recover true JSX text where
  // text is glued between a tag-close `>` and a following child tag start
  // anywhere on the line (e.g. `}>Hello<Bar/>`, `onClick={fn}>Save<Icon/>`).
  // We only trust `>` anchors that follow JSX-ish closers (`}`, quotes, `)`, `]`).
  return /[}"'\)\]]>[^<>{}]*[A-Za-z][^<>{}]*<\/?[A-Za-z]/.test(line);
}

function looksLikeCode(line) {
  const trimmed = line.trim();
  if (/[(),;=:]$/.test(trimmed)) return true;
  if (/(=>|&&|\|\||\?|\.\.\.)$/.test(trimmed)) return true;
  if (/^(const|let|var|function|return|import|export|if|for|while|switch|case|default)\b/.test(trimmed)) {
    return true;
  }
  if (/^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*\($/.test(trimmed)) return true;
  if (/^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*\([^\n]*\)$/.test(trimmed)) return true;
  return false;
}

function looksLikeOrphanText(line) {
  if (/[<>]/.test(line)) return false;
  if (/[{}]/.test(line)) return false;

  const trimmed = line.trim();
  if (isIgnorable(trimmed)) return false;
  if (/^t\(/.test(trimmed)) return false;
  if (looksLikeCode(line)) return false;

  return true;
}

// `function f<T>(codes: T): Record<...>` and `(a: Row<T>, b: Row<T>)` put a type signature between two
// generic brackets, which the JSX-text detector would read as text between tags. A fragment made only of
// `name: Type` pairs and brackets is a TypeScript signature, never copy.
function isTsSignatureFragment(text) {
  return /^[(,]?\s*[A-Za-z_$][\w$]*\??\s*:\s*[A-Za-z_$][\w$.]*\)?(\s*:\s*[A-Za-z_$][\w$.]*)?\s*$/.test(text);
}

export function scanText(source) {
  // CRLF-normalize once so Windows/WSL checkouts behave identically.
  const lines = source.split('\n').map((raw) => raw.replace(/\r$/, ''));
  const findings = [];
  let prevNonBlank = '';
  let inOrphanBareTextNode = false;
  let pendingUiName = null;
  let blankRun = 0;
  let typeBlockDepth = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const prev = index > 0 ? lines[index - 1] : '';
    if (/\/\/\s*i18n-ignore/.test(line) || /\/\/\s*i18n-ignore/.test(prev)) {
      inOrphanBareTextNode = false;
      pendingUiName = null;
      if (line.trim().length > 0) prevNonBlank = line;
      continue;
    }

    const attrRe = /\b(?:aria-label|placeholder|title|alt|message)="([^"{}]+)"/g;
    let match;
    while ((match = attrRe.exec(line)) !== null) {
      const text = match[1]?.trim() ?? '';
      if (!isIgnorable(text)) {
        findings.push({ line: index + 1, text });
      }
    }

    if (hasInlineJsxAnchor(line)) {
      const textRe = />([^<>{}]*[A-Za-z][^<>{}]*)</g;
      while ((match = textRe.exec(line)) !== null) {
        const text = match[1]?.trim() ?? '';
        if (!isIgnorable(text) && !/^t\(/.test(text) && !isTsSignatureFragment(text)) {
          findings.push({ line: index + 1, text });
        }
      }
    }

    const isOrphanLine = looksLikeOrphanText(line);

    if (inOrphanBareTextNode) {
      if (isOrphanLine) {
        findings.push({ line: index + 1, text: line.trim() });
      } else {
        inOrphanBareTextNode = false;
      }
    } else {
      const prevTrimmed = prevNonBlank.trim();
      const standaloneTagCloseHasAnchor =
        (prevTrimmed === '>' || prevTrimmed === '/>') && hasPriorMultilineJsxTagStart(lines, index - 2);

      if (endsWithJsxTagClose(prevNonBlank, standaloneTagCloseHasAnchor) && isOrphanLine) {
        findings.push({ line: index + 1, text: line.trim() });
        inOrphanBareTextNode = true;
      }
    }

    // ---- slot-gated detectors -------------------------------------------------
    // (A)/(B)/(C) above are unchanged and push straight to `findings`. Only the
    // new detectors below route through the isUserFacingCopy chokepoint, then
    // dedupe by `line\ttext` before appending.
    const lineFindings = [];

    // (D) UI-attribute {}-binding literals: aria-label={`...`} / ={'...'}.
    //     The (A) regex only sees attr="..."; `(?!t\()` skips {t('...')} bindings.
    const attrBindRe = /\b(aria-label|placeholder|title|alt)=\{\s*(?!t\()([`'"])((?:\\.|(?!\2)[^\\])*)\2\s*\}/g;
    let attrBindMatch;
    while ((attrBindMatch = attrBindRe.exec(line)) !== null) {
      const text = collapseTemplateHoles(attrBindMatch[3]);
      if (isUserFacingCopy(text, { kind: 'jsx-attr', strongUiContext: true })) {
        lineFindings.push({ line: index + 1, text });
      }
    }

    // (E) assigned/returned UI literal: (const|let|var|return) NAME = <literal(s)>.
    //     Gated on a UI variable NAME. The t()-skip is STRUCTURAL — it tests whether
    //     the RHS BEGINS with a `t(` call and never inspects the argument's shape.
    //     (Tested on the RHS slice rather than as an inline `(?!t\()` lookahead:
    //     `\s*` backtracks to zero-width, which would let the lookahead pass on the
    //     space before `t(` and silently defeat the guard.)
    const assignHeadRe = /\b(?:const|let|var|return)\s+([A-Za-z_$][\w$]*)\s*=\s*/;
    const headMatch = assignHeadRe.exec(line);
    const rhsStart = headMatch ? headMatch.index + headMatch[0].length : -1;
    const rhsIsTranslateCall = headMatch ? /^t\s*\(/.test(line.slice(rhsStart)) : false;
    if (headMatch && !rhsIsTranslateCall && isUiSlotName(headMatch[1])) {
      for (const literal of extractStringLiterals(line)) {
        if (literal.index < rhsStart) continue;
        const text = collapseTemplateHoles(literal.raw);
        if (isUserFacingCopy(text, { kind: 'assignment', strongUiContext: true })) {
          lineFindings.push({ line: index + 1, text });
        }
      }
      if (!/;/.test(stripStringLiterals(line))) {
        pendingUiName = { name: headMatch[1], linesLeft: 4 };
      }
    }

    // (E') cross-line ternary attribution for an armed UI name (`const label = cond` / `? 'A'` / `: 'B'`).
    //      MUST run before the pendingUiName decay below.
    if (pendingUiName && /^\s*[?:]/.test(line)) {
      for (const literal of extractStringLiterals(line)) {
        const text = collapseTemplateHoles(literal.raw);
        if (isUserFacingCopy(text, { kind: 'assignment', strongUiContext: true })) {
          lineFindings.push({ line: index + 1, text });
        }
      }
    }

    // TS type-member guard: after the .ts widening, `NAME: 'literal'` also matches
    // TypeScript member string-literal TYPES (`type Props = { label: 'Save' }`),
    // which are annotations, not runtime copy. Track type-block brace depth and
    // suppress Detector F inside one. Conservative by construction: it can only
    // SUPPRESS (never over-flag).
    const startsTypeDecl = /^\s*(?:export\s+)?(?:declare\s+)?(?:type|interface)\b/.test(line);
    if (startsTypeDecl || typeBlockDepth > 0) {
      typeBlockDepth += (line.match(/\{/g) || []).length - (line.match(/\}/g) || []).length;
      if (typeBlockDepth < 0) typeBlockDepth = 0;
    }
    const inTypeContext = startsTypeDecl || typeBlockDepth > 0;

    // (F) object-property literal: <indent-or-delimiter> NAME: <literal>.
    //     `^\s*` tolerance is what catches the real indented layerRegistry.ts shape.
    //     A ternary colon never carries a bare NAME: prefix, and `case 'x':` puts the
    //     quote BEFORE the colon, so neither matches. `NAME: t('...')` is not a
    //     quoted literal, so the t()-skip here is structural too.
    if (!inTypeContext) {
      const propRe = /(?:^\s*|[,{[(]\s*)([A-Za-z_$][\w$]*)\s*:\s*([`'"])((?:\\.|(?!\2)[^\\])*)\2/g;
      let propMatch;
      while ((propMatch = propRe.exec(line)) !== null) {
        const propertyName = propMatch[1];
        const text = collapseTemplateHoles(propMatch[3]);
        if (isUserFacingCopy(text, { kind: 'property', propertyName, strongUiContext: true })) {
          lineFindings.push({ line: index + 1, text });
        }
      }
    }

    // (G) a literal handed to a UI-text state setter: setError('...'), setNotice(cond ? x : '...').
    //     Gated on the setter NAME (set + a UI-text noun), so setStatus('error') / setMode('copy') never match.
    //     Every literal after the setter's opening parenthesis on the line is a candidate, except a t() key.
    const setterRe = /\bset(?:[A-Z]\w*?)?(?:Error|Notice|Message|Hint|Warning|Label|Title|Text|Note)\s*\(/g;
    let setterMatch;
    while ((setterMatch = setterRe.exec(line)) !== null) {
      const argStart = setterMatch.index + setterMatch[0].length;
      for (const literal of extractStringLiterals(line)) {
        if (literal.index < argStart) continue;
        if (/\bt\(\s*$/.test(line.slice(0, literal.index))) continue;
        const text = collapseTemplateHoles(literal.raw);
        if (isUserFacingCopy(text, { kind: 'assignment', strongUiContext: true })) {
          lineFindings.push({ line: index + 1, text });
        }
      }
    }

    // (H) a literal inside a UI attribute expression that is not a bare literal: a ternary or a fallback,
    //     aria-label={open ? 'Collapse' : 'Expand'}, title={tie ? "..." : undefined}, aria-label={label ?? 'More'}.
    // (I) a literal handed to window.confirm / window.alert.
    const exprHeadRe = /\b(?:aria-label|placeholder|title|alt|message)=\{|\b(?:window\.)?(?:confirm|alert)\(/g;
    let exprMatch;
    while ((exprMatch = exprHeadRe.exec(line)) !== null) {
      const argStart = exprMatch.index + exprMatch[0].length;
      for (const literal of extractStringLiterals(line)) {
        if (literal.index < argStart) continue;
        if (/\bt\(\s*$/.test(line.slice(0, literal.index))) continue;
        const text = collapseTemplateHoles(literal.raw);
        if (isUserFacingCopy(text, { kind: 'jsx-attr', strongUiContext: true })) {
          lineFindings.push({ line: index + 1, text });
        }
      }
    }

    const seen = new Set();
    for (const finding of lineFindings) {
      const dedupeKey = `${finding.line}\t${finding.text}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      findings.push(finding);
    }

    // pendingUiName decay/disarm — runs AFTER (E') by hard ordering requirement.
    if (pendingUiName) {
      pendingUiName.linesLeft -= 1;
      // Terminator scan runs on the literal-stripped line so a `${...}` hole
      // inside the copy cannot masquerade as a block boundary.
      const structural = stripStringLiterals(line);
      if (/[;{}]/.test(structural) || /\breturn\b/.test(structural) || pendingUiName.linesLeft <= 0) {
        pendingUiName = null;
      }
    }

    if (line.trim().length === 0) {
      blankRun += 1;
      if (blankRun > 1) pendingUiName = null;
    } else {
      blankRun = 0;
      prevNonBlank = line;
    }
  }

  return findings;
}

// Detectors A–I read the file line by line (scanText); detector J (scripts/i18n-ast-literals.mjs) parses it
// and sees literals in any shape. scanFile reports the union, one finding per line and text.
export function scanFile(absPath) {
  const source = readFileSync(absPath, 'utf-8');
  const findings = [...scanText(source), ...scanSourceAst(source, absPath, isUserFacingCopy)];
  const seen = new Set();
  const out = [];
  for (const finding of findings.sort((a, b) => a.line - b.line)) {
    const key = `${finding.line}\t${finding.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...finding, file: absPath });
  }
  return out;
}

function collectSourceFiles(dir) {
  if (!existsSync(dir)) return []; // a missing configured dir is non-fatal
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectSourceFiles(abs));
      continue;
    }
    const isSource = entry.name.endsWith('.ts') || entry.name.endsWith('.tsx');
    const isExcluded = SOURCE_EXCLUDE_SUFFIXES.some((suffix) => entry.name.endsWith(suffix));
    if (isSource && !isExcluded) files.push(abs);
  }
  return files;
}

function toRepoRelativePosix(absPath) {
  return relative(ROOT, absPath).split('\\').join('/');
}

export function listScannedFiles() {
  const files = SCAN_DIRS.flatMap((dir) => collectSourceFiles(dir));
  return [...new Set(files)].map(toRepoRelativePosix).sort();
}

/**
 * The allowlist (scripts/i18n-allowlist.json). Every entry carries a reason; an entry without one is a
 * configuration error (rc 2), so nothing can be exempted silently.
 *   files:    { "src/...": [{ text, reason }] }  source literals that stay as they are (detectors A–J)
 *   names:    [{ text, reason }]                 names removed from catalog values before detector K
 *   sameWord: { lang: { "ns:key": { value, reason } } }  a translation spelled exactly like the English
 */
export function loadAllowlist(path = ALLOWLIST_PATH) {
  if (!existsSync(path)) return { files: {}, names: [], sameWord: {} };

  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf-8'));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`failed to parse allowlist at ${path}: ${message}`);
  }
  for (const [file, entries] of Object.entries(parsed.files ?? {})) {
    if (!Array.isArray(entries)) throw new Error(`allowlist files["${file}"] is not an array`);
    for (const entry of entries) {
      if (!entry || typeof entry.text !== 'string' || typeof entry.reason !== 'string' || entry.reason.trim() === '') {
        throw new Error(`allowlist files["${file}"] entry needs text and reason: ${JSON.stringify(entry)}`);
      }
    }
  }
  return { files: {}, names: [], sameWord: {}, ...parsed };
}

function isAllowlisted(finding, allowlist) {
  const relPath = toRepoRelativePosix(finding.file);
  const entries = allowlist.files?.[relPath];
  return Array.isArray(entries) && entries.some((entry) => entry.text === finding.text);
}

function main() {
  try {
    const allowlist = loadAllowlist();
    const findings = listScannedFiles()
      .map((relPath) => join(ROOT, relPath))
      .flatMap(scanFile)
      .filter((finding) => !isAllowlisted(finding, allowlist));

    for (const finding of findings) {
      const relPath = toRepoRelativePosix(finding.file);
      console.log(`${relPath}:${finding.line}: un-externalized literal: ${JSON.stringify(finding.text)}`);
    }

    // Detector K: catalog values that are still English (web and server catalogs).
    const identical = LOCALE_CHECK
      ? identicalValueFindings({ webLocalesDir: WEB_LOCALES_DIR, serverLocalesDir: SERVER_LOCALES_DIR, allowlist })
      : { findings: [], config: [] };
    if (identical.config.length > 0) throw new Error(identical.config.join('; '));
    for (const finding of identical.findings) {
      console.log(`locale ${finding.lang} ${finding.key}: ${finding.message}`);
    }

    process.exitCode = findings.length + identical.findings.length > 0 ? 1 : 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[i18n-check] runtime failure: ${message}`);
    process.exitCode = 2;
  }
}

const invokedPath = process.argv[1] ? realpathSync(process.argv[1]) : '';
let currentPath = '';
try {
  currentPath = realpathSync(fileURLToPath(import.meta.url));
} catch {
  currentPath = '';
}

if (invokedPath && currentPath && invokedPath === currentPath) {
  main();
}
