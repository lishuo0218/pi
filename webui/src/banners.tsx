// The notices stacked under the top bar: why the session stopped working (pi
// down, pi exited, this tab read-only), how many messages are queued, and a
// retry in progress. Each is a live region, so a screen reader hears it.
import type { ComponentChildren, JSX } from "preact";
import type { RetryInfo } from "./record-binder";

/** A problem that keeps the session from working; stays until it is fixed. */
export function ProblemBanner({ children }: { children: ComponentChildren }): JSX.Element {
  return (
    <div class="retry-banner crash" role="alert">
      {children}
    </div>
  );
}

/** Messages pi queued while a run is in progress. */
export function QueueBar({ count, onClear }: { count: number; onClear: () => void }): JSX.Element {
  return (
    <div class="queue-bar" role="status">
      <span>队列中 {count} 条消息（运行结束后依次处理）</span>
      <button class="queue-clear" onClick={onClear}>
        清空
      </button>
    </div>
  );
}

/** A retry in progress, with the error that caused it and a cancel button. */
export function RetryBanner({ retry, onCancel }: { retry: RetryInfo; onCancel: () => void }): JSX.Element {
  return (
    <div class="retry-banner" role="status">
      <span class="spinner" />
      重试中 ({retry.attempt}/{retry.maxAttempts})：{retry.errorMessage}
      <button class="queue-clear" onClick={onCancel}>
        取消重试
      </button>
    </div>
  );
}