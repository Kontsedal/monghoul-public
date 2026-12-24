/**
 * The Monaco hover and signature help of one SQL editor. Each answers only for
 * its own model, from the tab's source in `sqlEditorState.ts`, and the editor disposes them when it
 * goes. The work is in the pure `sqlHover.ts` and `sqlSignature.ts`.
 */
import type * as Monaco from 'monaco-editor';
import { functionsNamed } from './functions/sqlFunctions';
import { isParametric, parameterIndex, signatureAt, signatureInfo } from './functions/sqlSignature';
import { sqlCompletion } from './sqlEditorState';
import { hoverAt } from './sqlHover';

const dialectOf = (quote: string | undefined) => (quote === '`' ? 'clickhouse' : 'postgresql');

/** Register the hover of `editor`'s model, for the tab `tabId`. */
export function registerSqlHover(
  monaco: typeof Monaco,
  editor: Monaco.editor.IStandaloneCodeEditor,
  tabId: string
): Monaco.IDisposable {
  return monaco.languages.registerHoverProvider('sql', {
    provideHover(model, position) {
      if (model !== editor.getModel()) return null;
      const source = sqlCompletion(tabId);
      const hover = hoverAt(
        model.getValue(),
        model.getOffsetAt(position),
        source,
        dialectOf(source.quote)
      );
      if (!hover) return null;
      const start = model.getPositionAt(hover.start);
      const end = model.getPositionAt(hover.end);
      return {
        range: new monaco.Range(start.lineNumber, start.column, end.lineNumber, end.column),
        contents: hover.lines.map((line) => ({ value: line }))
      };
    }
  });
}

/** Register the signature help of `editor`'s model, for the tab `tabId`. */
export function registerSqlSignatureHelp(
  monaco: typeof Monaco,
  editor: Monaco.editor.IStandaloneCodeEditor,
  tabId: string
): Monaco.IDisposable {
  return monaco.languages.registerSignatureHelpProvider('sql', {
    signatureHelpTriggerCharacters: ['(', ','],
    signatureHelpRetriggerCharacters: [')'],
    provideSignatureHelp(model, position) {
      if (model !== editor.getModel()) return null;
      const dialect = dialectOf(sqlCompletion(tabId).quote);
      const call = signatureAt(model.getValue(), model.getOffsetAt(position), dialect);
      if (!call) return null;
      const overloads = functionsNamed(dialect, call.fn);
      if (overloads.length === 0) return null;
      const signatures = overloads.map((fn) => {
        const info = signatureInfo(fn);
        // `quantile(0.5|`: the first bracket may hold the levels or the arguments, so a
        // parametric function marks no parameter.
        if (isParametric(fn)) return { label: info.label, documentation: fn.doc, parameters: [] };
        const active = parameterIndex(info, call.active);
        return {
          label: info.label,
          documentation: fn.doc,
          parameters: info.parameters,
          // Each overload marks its own parameter: `...` takes every argument past the list.
          ...(active === null ? {} : { activeParameter: active })
        };
      });
      // The first overload that takes the argument the caret is in.
      const fits = signatures.findIndex((s) => 'activeParameter' in s);
      return {
        value: {
          signatures,
          activeSignature: Math.max(fits, 0),
          activeParameter: call.active
        },
        dispose() {}
      };
    }
  });
}
