// SPDX-License-Identifier: Apache-2.0
//
// Detector J of scripts/check-i18n.mjs: user-visible string literals found by parsing the file with the
// TypeScript compiler, not by reading it line by line. The line detectors A–I in check-i18n.mjs only see
// a literal in a shape they know (attr="...", label: '...', setError('...')). This one sees every string
// literal, template literal and JSX text node, and drops the positions that cannot reach the screen:
//   - imports/exports, type positions, property names, element-access keys;
//   - arguments of t(), i18n.t(), console.*, require(), document.querySelector*() and similar;
//   - anything inside `throw ...` or `new SomethingError(...)` (developer messages; the UI maps them);
//   - the operands of ===, !==, ==, != and `case` labels (comparisons against a value, not copy);
//   - JSX attributes that are not text (className, data-*, href, ...).
// What is left is reported only when it reads as prose (isUserFacingCopy). JSX text is always UI.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let ts = null;
try {
  ts = require('typescript');
} catch {
  ts = null; // check-i18n.mjs reports a runtime failure (rc 2) when the detector is needed and absent.
}

export function astDetectorAvailable() {
  return ts !== null;
}

// JSX attributes whose string value is shown or read aloud.
const TEXT_ATTR_RE = /^(aria-label|aria-description|aria-valuetext|aria-roledescription|aria-placeholder|title|alt|placeholder|label|labelOpen|labelClosed|message|hint|tooltip|description|caption|heading|header|summary|emptyText|confirmText|text)$/i;

// Callees whose string arguments are keys, selectors or developer output, never copy.
const NON_COPY_CALLEE_RE = /^(t|i18n\.t|i18next\.t|.*\.t|console\.\w+|require|import|.*\.querySelector(All)?|.*\.getElementById|.*\.closest|.*\.matches|.*\.setAttribute|.*\.getAttribute|.*\.removeAttribute|.*\.hasAttribute|.*\.addEventListener|.*\.removeEventListener|.*\.dispatchEvent|.*\.getItem|.*\.setItem|.*\.removeItem|.*\.startsWith|.*\.endsWith|.*\.includes|.*\.indexOf|.*\.split|.*\.replace|.*\.replaceAll|.*\.join|.*\.get|.*\.set|.*\.has|.*\.delete|.*\.append|.*\.postMessage|fetch|fetchJson|.*\.fetchJson|new URL|URLSearchParams|RegExp|.*\.exists|.*\.hasResourceBundle|.*\.getFixedT|.*\.changeLanguage|.*\.mark|.*\.measure|.*\.warn|.*\.error|.*\.info|.*\.debug|.*\.log)$/;

function calleeText(sf, call) {
  return call.expression.getText(sf).replace(/\s+/g, '');
}

function isErrorConstructor(sf, node) {
  if (!ts.isNewExpression(node)) return false;
  return /Error$/.test(node.expression.getText(sf));
}

/** True when the literal sits somewhere its text cannot reach the screen. */
function isNonCopyPosition(sf, node) {
  const parent = node.parent;
  if (!parent) return true;
  if (ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) || ts.isExternalModuleReference(parent)) return true;
  if (ts.isImportTypeNode?.(parent) || ts.isLiteralTypeNode(parent)) return true;
  if ((ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent) || ts.isPropertySignature(parent)
    || ts.isMethodDeclaration(parent) || ts.isEnumMember(parent)) && parent.name === node) return true;
  if (ts.isElementAccessExpression(parent) && parent.argumentExpression === node) return true;
  if (ts.isBinaryExpression(parent) && /^(===|!==|==|!=|in|instanceof)$/.test(parent.operatorToken.getText(sf))) return true;
  if (ts.isCaseClause(parent)) return true;
  if (ts.isTaggedTemplateExpression(parent)) return true;
  if (ts.isJsxAttribute(parent)) return !TEXT_ATTR_RE.test(parent.name.getText(sf));
  if (ts.isCallExpression(parent) && parent.arguments.includes(node)
    && NON_COPY_CALLEE_RE.test(calleeText(sf, parent))) return true;

  // Walk up: type positions, throw statements, Error constructors, console/t() calls further out.
  for (let cur = parent; cur && !ts.isSourceFile(cur); cur = cur.parent) {
    if (ts.isTypeNode(cur) && !ts.isTypeQueryNode?.(cur)) return true;
    if (ts.isThrowStatement(cur)) return true;
    if (isErrorConstructor(sf, cur)) return true;
    if (ts.isCallExpression(cur) && /^(console\.\w+|t|i18n\.t|.*\.t)$/.test(calleeText(sf, cur))) return true;
    if (ts.isJsxAttribute(cur)) return !TEXT_ATTR_RE.test(cur.name.getText(sf));
    if (ts.isBlock(cur) || ts.isFunctionLike(cur) || ts.isClassLike(cur)) break;
  }
  return false;
}

function literalText(node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    return [node.head.text, ...node.templateSpans.map((span) => span.literal.text)].join(' ');
  }
  return null;
}

// Unit symbols are not words: "{{n}} ha (…)" or "12 px" is not English copy.
const UNIT_WORDS = new Set(['ha', 'px', 'km', 'm', 'kb', 'mb', 'gb', 'tb', 'ms', 'dppx', 'em', 'rem', 'vh', 'vw']);

/** The words of `text` that are not unit symbols (letters only, at least two). */
export function proseWords(text) {
  return (String(text).match(/[A-Za-zÀ-ɏ]{2,}/g) || []).filter((w) => !UNIT_WORDS.has(w.toLowerCase()));
}

// An SVG path ("M50,0 A50,50 0 1 1 49.99,0 Z") reads as capitalized letters plus numbers.
const SVG_PATH_RE = /^[MLAZCQHVST][\d\s,.\-MLAZCQHVSTmlazcqhvst]*$/;

/**
 * Whether a literal outside JSX text is copy. The app's English copy is sentence case, so a literal whose
 * first letter is lower case (diagnostics, keys, CSS, CLI commands, file-name templates) is not copy here.
 */
function readsAsCopyOutsideJsx(text) {
  if (/^[^A-Za-z]*[a-z]/.test(text)) return false;
  if (SVG_PATH_RE.test(text)) return false;
  return true;
}

function hasIgnoreComment(lines, lineIndex) {
  return /\/\/\s*i18n-ignore/.test(lines[lineIndex] ?? '') || /\/\/\s*i18n-ignore/.test(lines[lineIndex - 1] ?? '');
}

/**
 * Detector J. Returns [{ line, text }] for every user-visible literal in `source`. `isUserFacingCopy` is the
 * shared classifier from check-i18n.mjs (passed in to keep one classifier and avoid an import cycle).
 */
export function scanSourceAst(source, fileName, isUserFacingCopy) {
  if (!ts) throw new Error('typescript is not installed: run npm ci in web/ (detector J needs the compiler)');
  const kind = fileName.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, kind);
  const lines = source.split('\n');
  const findings = [];

  const visit = (node) => {
    let text = null;
    let jsxText = false;
    if (ts.isJsxText(node)) {
      text = node.text;
      jsxText = true;
    } else if (!ts.isTemplateSpan(node.parent ?? node) || ts.isTemplateExpression(node)) {
      text = literalText(node);
    }
    if (text !== null) {
      const collapsed = text.replace(/\s+/g, ' ').trim();
      const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      if (collapsed && !hasIgnoreComment(lines, line)
        && proseWords(collapsed).length > 0
        && (jsxText || (!isNonCopyPosition(sf, node) && readsAsCopyOutsideJsx(collapsed)))
        && isUserFacingCopy(collapsed, { kind: 'any', strongUiContext: jsxText })) {
        findings.push({ line: line + 1, text: collapsed });
      }
      if (ts.isTemplateExpression(node)) {
        // The holes can hold their own literals (cond ? 'a' : 'b'): visit only the span expressions.
        for (const span of node.templateSpans) visit(span.expression);
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return findings;
}
