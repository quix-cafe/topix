/**
 * An EventSource that is connected only while its tab is visible.
 *
 * Over plain HTTP the browser allows 6 open connections per host, shared by every tab of the
 * app, and each event stream (live sync, activity feed, every watched job) holds one for as long
 * as it is open. A few open tabs used that up: the visible tab's requests — fetching the vault
 * changes a running hunt wrote, its progress stream — then queued until a stream closed, so the
 * hunt looked frozen. Hidden tabs now let their streams go and reconnect when shown again.
 * Every stream here sends its current state on (re)connect, so nothing is missed meanwhile.
 *
 * Drop-in for `new EventSource(url)`: set onmessage / onopen / onerror, read readyState, call
 * close(). `url` may be a function, re-read on each reconnect (e.g. to resume after an id).
 * While paused, readyState reports CONNECTING, so callers don't treat it as a dead stream.
 */
export class VisibleEventSource {
  constructor(url) {
    this.url = url;
    this.onmessage = null;
    this.onopen = null;
    this.onerror = null;
    this._es = null;
    this._closed = false;
    this._onVisibility = () => (document.hidden ? this._pause() : this._open());
    document.addEventListener("visibilitychange", this._onVisibility);
    if (!document.hidden) this._open();
  }

  get readyState() {
    if (this._closed) return EventSource.CLOSED;
    return this._es ? this._es.readyState : EventSource.CONNECTING;
  }

  _open() {
    if (this._closed || this._es) return;
    const es = new EventSource(typeof this.url === "function" ? this.url() : this.url);
    es.onmessage = (ev) => this.onmessage?.(ev);
    es.onopen = (ev) => this.onopen?.(ev);
    es.onerror = (ev) => {
      if (this._es !== es) return;
      // The browser gave up on it (e.g. an error response while the backend restarts): this
      // one stays closed, as a native EventSource does — callers that retry open a new one
      if (es.readyState === EventSource.CLOSED) this.close();
      this.onerror?.(ev);
    };
    this._es = es;
  }

  _pause() {
    const es = this._es;
    this._es = null;
    es?.close();
  }

  close() {
    this._closed = true;
    document.removeEventListener("visibilitychange", this._onVisibility);
    this._pause();
  }
}
