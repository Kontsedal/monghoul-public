import {
  collectDiagnostics,
  downloadDiagnostics,
  openReportEmail
} from '@renderer/platform/diagnostics';
import { cn } from '@renderer/utils/cn';
import { logger } from '@renderer/utils/logger';
import { cva } from 'class-variance-authority';
import type React from 'react';
import {
  Component,
  type ErrorInfo,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState
} from 'react';
import type { IconType } from 'react-icons';
import {
  MdBugReport,
  MdCheck,
  MdContentCopy,
  MdEmail,
  MdError,
  MdFileDownload,
  MdRefresh,
  MdWarning
} from 'react-icons/md';

// Shared styling for the crash-screen action buttons, over bridged theme tokens.
const crashButton = cva(
  'px-3 py-1.5 text-xs font-medium rounded-lg transition-colors cursor-pointer',
  {
    variants: {
      variant: {
        secondary:
          'bg-background-secondary border border-[var(--color-border-control)] text-foreground-secondary',
        primary: 'bg-action text-action-text'
      }
    },
    defaultVariants: { variant: 'secondary' }
  }
);

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
  errorInfo: ErrorInfo | null;
  exporting: boolean;
  exported: boolean;
  /** Why the last Export failed, shown under the buttons; null when it did not fail. */
  exportError: string | null;
}

export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      errorInfo: null,
      exporting: false,
      exported: false,
      exportError: null
    };
  }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    this.setState({ errorInfo });
    logger.error('ErrorBoundary caught an error', error, {
      componentStack: errorInfo.componentStack
    });
  }

  handleReload = (): void => {
    window.location.reload();
  };

  handleReset = (): void => {
    this.setState({
      hasError: false,
      error: null,
      errorInfo: null,
      exporting: false,
      exported: false,
      exportError: null
    });
  };

  handleExportDiagnostics = async (): Promise<void> => {
    this.setState({ exporting: true, exportError: null });
    try {
      const bundle = await collectDiagnostics({
        error: this.state.error,
        componentStack: this.state.errorInfo?.componentStack
      });
      // Awaited: without it the button would flip to "Exported" while the save dialog is still
      // open. A cancel writes nothing, so it claims nothing.
      const outcome = await downloadDiagnostics(bundle, 'monghoul-crash');
      if (outcome === 'cancelled') return;
      this.setState({ exported: true });
      setTimeout(() => this.setState({ exported: false }), 3000);
    } catch (error) {
      // The host's save dialog or its write failed. A blob download does not save in the Tauri
      // webview, so it is no fallback here: the screen says why instead.
      // `downloadDiagnostics` itself falls back to a blob only where there is no host.
      this.setState({
        exportError: error instanceof Error && error.message ? error.message : String(error)
      });
    } finally {
      this.setState({ exporting: false });
    }
  };

  handleEmailReport = (): void => {
    openReportEmail(`Crash: ${this.state.error?.message || 'Unknown error'}`);
  };

  render(): ReactNode {
    if (this.state.hasError) {
      if (this.props.fallback) {
        return this.props.fallback;
      }

      return (
        <div className="h-full flex items-center justify-center p-4 overflow-auto bg-background">
          <div className="max-w-lg w-full">
            <div className="flex justify-center mb-4">
              <div className="w-14 h-14 rounded-full flex items-center justify-center bg-[color-mix(in_srgb,var(--color-error)_12%,transparent)]">
                <MdError className="text-3xl text-error" />
              </div>
            </div>

            <h1 className="text-lg font-semibold text-center mb-1 text-foreground">
              Something went wrong
            </h1>
            <p className="text-xs text-center mb-4 text-foreground-tertiary">
              Export diagnostics and send them to support for help.
            </p>

            <div className="border rounded-lg overflow-hidden mb-4 bg-background-secondary border-border">
              <div className="px-3 py-1.5 border-b flex items-center gap-2 bg-background-tertiary border-border">
                <MdBugReport size={14} className="text-error" />
                <span className="text-xs font-medium text-foreground-secondary">Error Details</span>
              </div>
              <div className="p-3">
                <p className="font-mono text-xs break-all text-error">
                  {this.state.error?.name}: {this.state.error?.message}
                </p>
                {this.state.errorInfo?.componentStack && (
                  <details className="mt-2">
                    <summary className="text-11 cursor-pointer text-foreground-tertiary">
                      Component Stack
                    </summary>
                    <pre className="mt-1 text-11 overflow-auto max-h-24 p-2 rounded text-foreground-tertiary bg-background">
                      {this.state.errorInfo.componentStack}
                    </pre>
                  </details>
                )}
              </div>
            </div>

            <div className="flex flex-wrap gap-2 justify-center">
              <button
                type="button"
                onClick={this.handleExportDiagnostics}
                disabled={this.state.exporting}
                className={cn(
                  crashButton(),
                  'flex items-center gap-1.5',
                  this.state.exported && 'text-success',
                  this.state.exporting && 'opacity-60'
                )}
              >
                {this.state.exported ? <MdCheck size={14} /> : <MdFileDownload size={14} />}
                {this.state.exporting
                  ? 'Exporting...'
                  : this.state.exported
                    ? 'Downloaded'
                    : 'Export Diagnostics'}
              </button>
              <button
                type="button"
                onClick={this.handleEmailReport}
                className={cn(crashButton(), 'flex items-center gap-1.5')}
              >
                <MdEmail size={14} />
                Email Support
              </button>
              <button type="button" onClick={this.handleReset} className={crashButton()}>
                Try Again
              </button>
              <button
                type="button"
                onClick={this.handleReload}
                className={cn(crashButton({ variant: 'primary' }), 'flex items-center gap-1.5')}
              >
                <MdRefresh size={14} />
                Reload App
              </button>
            </div>
            {this.state.exportError !== null && (
              <p role="alert" className="mt-3 text-xs text-center break-words text-error">
                Failed to export diagnostics: {this.state.exportError}
              </p>
            )}
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

/**
 * Auto-recovering error boundary for components like Monaco that can
 * throw transient disposal errors during React tree restructuring.
 * Silently remounts children on error (up to maxRetries).
 */
interface SilentRecoveryProps {
  children: ReactNode;
  maxRetries?: number;
}

interface SilentRecoveryState {
  hasError: boolean;
  retryKey: number;
  retryCount: number;
}

export class SilentRecoveryBoundary extends Component<SilentRecoveryProps, SilentRecoveryState> {
  static defaultProps = { maxRetries: 3 };

  constructor(props: SilentRecoveryProps) {
    super(props);
    this.state = { hasError: false, retryKey: 0, retryCount: 0 };
  }

  static getDerivedStateFromError(): Partial<SilentRecoveryState> {
    return { hasError: true };
  }

  private recoveryTimer: ReturnType<typeof setTimeout> | null = null;

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    logger.error('SilentRecoveryBoundary caught error (will retry)', error, {
      componentStack: errorInfo.componentStack,
      retryCount: this.state.retryCount
    });

    const maxRetries = this.props.maxRetries ?? 3;
    if (this.state.retryCount < maxRetries) {
      // Schedule recovery on next tick to let React finish error handling
      setTimeout(() => {
        this.setState((prev) => ({
          hasError: false,
          retryKey: prev.retryKey + 1,
          retryCount: prev.retryCount + 1
        }));
      }, 0);
    } else {
      // Exhausted retries — schedule a delayed recovery attempt so the editor
      // can come back after transient issues (e.g. drag-and-drop) settle down
      if (this.recoveryTimer) clearTimeout(this.recoveryTimer);
      this.recoveryTimer = setTimeout(() => {
        this.setState((prev) => ({
          hasError: false,
          retryKey: prev.retryKey + 1,
          retryCount: 0
        }));
      }, 500);
    }
  }

  componentWillUnmount(): void {
    if (this.recoveryTimer) clearTimeout(this.recoveryTimer);
  }

  render(): ReactNode {
    // Exhausted retries — show placeholder with recovery hint instead of nothing
    if (this.state.hasError && this.state.retryCount >= (this.props.maxRetries ?? 3)) {
      return (
        <div className="h-full w-full flex items-center justify-center text-foreground-tertiary text-11">
          Recovering editor...
        </div>
      );
    }

    // While in error state waiting for the setTimeout recovery, render nothing
    if (this.state.hasError) {
      return null;
    }

    // Use key to force fresh mount on recovery
    return (
      <div key={this.state.retryKey} className="h-full w-full">
        {this.props.children}
      </div>
    );
  }
}

// Parse error string into structured parts
function parseError(error: string): {
  type: string | null;
  message: string;
  details: string | null;
} {
  // Match patterns like "MongoServerError: message" or "TypeError: message"
  const typeMatch = error.match(/^([A-Z][A-Za-z]*(?:Error|Exception)):\s*/);
  if (typeMatch) {
    const type = typeMatch[1] ?? null;
    const rest = error.slice(typeMatch[0].length);

    // Check if there's a stack trace (lines starting with "at ")
    const stackIndex = rest.indexOf('\n    at ');
    if (stackIndex !== -1) {
      return {
        type,
        message: rest.slice(0, stackIndex).trim(),
        details: rest.slice(stackIndex).trim()
      };
    }

    return { type, message: rest.trim(), details: null };
  }

  // No recognizable error type — check for stack trace
  const stackIndex = error.indexOf('\n    at ');
  if (stackIndex !== -1) {
    return {
      type: null,
      message: error.slice(0, stackIndex).trim(),
      details: error.slice(stackIndex).trim()
    };
  }

  return { type: null, message: error.trim(), details: null };
}

// Inline error display for query errors
interface InlineErrorProps {
  error: string;
  title?: string;
  onRetry?: () => void;
  /**
   * The pill's text, given by an engine that knows its error's code (a SQL error's code and
   * SQLSTATE). With it, `error` is the message as it is, never parsed.
   */
  badge?: string;
  /** What Copy does, through the caller's clipboard; it writes `error` when absent. */
  onCopy?: () => void;
  /** Lines and actions under the message (a SQL error's detail, hint and Retry). */
  children?: React.ReactNode;
  /**
   * The message is the app's own sentence, not a server's text: the body font at a readable line
   * length, not the monospace block a server error takes (a SQL write's unknown outcome).
   */
  prose?: boolean;
  /**
   * `warning` for an outcome that is not known to be a failure, such as a write whose reply was
   * lost: the icon and the pill take the warning color.
   */
  tone?: 'error' | 'warning';
  /** The header's shape in place of the tone's own, such as a work state's (`STATUS_ICON`). */
  icon?: IconType;
}

export const InlineError = ({
  error,
  title = 'Error',
  badge,
  onCopy,
  children,
  prose = false,
  tone = 'error',
  icon: Icon
}: InlineErrorProps): React.JSX.Element => {
  const [copied, setCopied] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const parsed =
    badge === undefined ? parseError(error) : { type: badge, message: error, details: null };

  // The "Copied" mark's reset, cleared when the box leaves the page first.
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(copiedTimer.current), []);
  const handleCopy = useCallback(() => {
    const done = () => {
      setCopied(true);
      clearTimeout(copiedTimer.current);
      copiedTimer.current = setTimeout(() => setCopied(false), 2000);
    };
    if (onCopy) {
      onCopy();
      done();
      return;
    }
    navigator.clipboard.writeText(error).then(done);
  }, [error, onCopy]);

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Header. Deliberately the same band as the result header
          (`px-3 py-1` over background-secondary, which every shipped theme
          derives `sections.resultViewer.headerBackground` from): this replaces
          the result view in the same panel, so a failed run must not change the
          panel's header height or shade. The error icon is bare rather than set
          in a tinted tile, which would push the band past the result header's
          height and put a second red box next to the error-type pill. */}
      <div className="flex items-center justify-between gap-2 px-3 py-1 border-b shrink-0 border-border bg-background-secondary">
        <div className="flex items-center gap-2 min-w-0">
          {Icon ? (
            <Icon
              size={15}
              className={cn('shrink-0', tone === 'warning' ? 'text-warning' : 'text-error')}
              data-tone={tone}
            />
          ) : tone === 'warning' ? (
            <MdWarning size={15} className="shrink-0 text-warning" data-tone="warning" />
          ) : (
            <MdError size={15} className="shrink-0 text-error" />
          )}
          {/* The title truncates at a narrow width, with its full text in a tooltip; the pill
              gives up its width first (`shrink-[4]`), so the title stays readable longest. */}
          <span title={title} className="text-13 font-semibold min-w-0 truncate text-foreground">
            {title}
          </span>
          {parsed.type && (
            /* Titled: this pill is the error's CLASS, `MongoServerError`, and it clips to
               nothing readable in a narrow panel. It is the first thing someone searches for
               when a query fails. */
            <code
              title={parsed.type}
              className={cn(
                'min-w-0 shrink-[4] truncate text-11 px-1.5 py-0.5 rounded-full font-medium',
                tone === 'warning'
                  ? 'text-warning bg-[color-mix(in_srgb,var(--color-warning)_15%,transparent)]'
                  : 'text-error bg-[color-mix(in_srgb,var(--color-error)_15%,transparent)]'
              )}
            >
              {parsed.type}
            </code>
          )}
        </div>
        <button
          type="button"
          onClick={handleCopy}
          className={cn(
            'shrink-0 flex items-center gap-1.5 px-1.5 py-1 rounded text-11 font-medium transition-colors',
            copied
              ? 'text-success'
              : 'text-foreground-tertiary hover:bg-hover hover:text-foreground-secondary'
          )}
        >
          {copied ? <MdCheck size={13} /> : <MdContentCopy size={13} />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>

      {/* Error message — `pl-9` rather than `px-4` so the message lines up with the TITLE above
          it, not with the band's own edge. The header is `px-3` plus a 15px icon plus `gap-2`,
          which puts the title at 35px; at `px-4` the message would start 19px to the LEFT of the
          heading it belongs to, and read as a stray block of text. */}
      <div className="pl-9 pr-4 py-3.5 flex-1 overflow-auto">
        {prose ? (
          <p className="text-13 whitespace-pre-wrap break-words leading-relaxed m-0 max-w-[72ch] text-foreground">
            {parsed.message}
          </p>
        ) : (
          <pre className="text-13 font-mono whitespace-pre-wrap break-words leading-relaxed m-0 text-foreground">
            {parsed.message}
          </pre>
        )}
        {children}

        {/* Stack trace / details (collapsible) */}
        {parsed.details && (
          <div className="mt-3">
            <button
              type="button"
              onClick={() => setShowDetails(!showDetails)}
              className="flex items-center gap-1.5 text-11 font-medium transition-colors text-left text-foreground-tertiary hover:text-foreground-secondary"
            >
              <span
                className={cn(
                  'transition-transform inline-block text-9',
                  showDetails && 'rotate-90'
                )}
              >
                &#9654;
              </span>
              Stack Trace
            </button>
            {showDetails && (
              <pre className="text-11 font-mono whitespace-pre-wrap break-words leading-relaxed m-0 mt-2 p-3 rounded-md overflow-auto max-h-48 text-foreground-tertiary bg-background-tertiary">
                {parsed.details}
              </pre>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
