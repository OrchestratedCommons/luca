// SPDX-License-Identifier: Apache-2.0

/**
 * Shared thrown-value formatter.
 *
 * The PDF export path must not discard its exception at bare `catch {`
 * sites, or the emitted string could name a *category* but never a *cause*. This
 * helper is the single shared surface that turns any thrown value — `Error`,
 * subclass, or an arbitrary non-Error throwable — into a stable `{ name, message }`
 * pair suitable for a UI detail line and a devtools `console.error`.
 *
 * Contract:
 *   - `Error` (and subclasses) → `{ name: e.name, message: e.message }`.
 *   - Non-`Error` throwables (string, object, undefined, null, …) → a stable,
 *     non-throwing description: `name` falls back to the runtime type tag,
 *     `message` to `String(e)` — or, when coercing a hostile value to a string
 *     itself throws, to a stable unprintable fallback.
 *   - TOTAL: this function NEVER throws. It is the diagnostic surface —
 *     the code that runs when everything else has already failed. A hostile
 *     throwable (`Object.create(null)`, an object whose `toString` /
 *     `Symbol.toPrimitive` throws, or an `Error` subclass whose `name`/`message`
 *     getters throw) must not turn the diagnostic catch into a NEW unhandled
 *     rejection. The whole body is therefore wrapped so the worst case degrades
 *     to a stable type-tag + unprintable-message pair, never a throw.
 *   - NEVER reads or returns `e.stack`. No stack, no `cause` chain, no
 *     serialization of arbitrary object properties.
 *   - Pure, synchronous, no i18n, no console — a formatter only.
 */

export interface ThrownDetail {
  name: string;
  message: string;
}

/** Runtime type tag for a non-Error throwable (a stable `name` fallback). */
function typeTag(e: unknown): string {
  if (e === null) return 'null';
  if (e === undefined) return 'undefined';
  if (Array.isArray(e)) return 'array';
  return typeof e;
}

/**
 * Stable, non-throwing fallback `message` for a throwable whose string coercion
 * itself throws. This is developer copy passed through i18n interpolation,
 * not a user-facing sentence, and is not scanned as UI copy.
 */
const UNPRINTABLE_MESSAGE = '<unprintable throwable>';

export function describeThrown(e: unknown): ThrownDetail {
  try {
    if (e instanceof Error) {
      // name/message are plain string data properties on a normal Error; reading
      // them cannot throw. A hostile subclass overriding them with throwing
      // getters is caught by the enclosing try/catch (totality).
      return { name: e.name, message: e.message };
    }
    return { name: typeTag(e), message: String(e) };
  } catch {
    // Totality: `String(e)` can itself throw for Object.create(null) or a
    // throwable with a throwing toString / Symbol.toPrimitive. Never propagate
    // that — degrade to a stable pair instead. typeTag cannot throw.
    return { name: typeTag(e), message: UNPRINTABLE_MESSAGE };
  }
}
