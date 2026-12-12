/* ═════════════════════════════════════════════════════════════════════
   lan-error-hint.js — decide whether a failed assistant turn deserves the
   "check macOS Local Network permission" hint.

   When macOS blocks the omp child from reaching a LAN model service
   (`http://192.168.x.x/v1`), the request stalls and Bun reports a generic
   connection failure with no HTTP status. The same wording also appears for a
   plain offline / refused connection, so the UI phrases the hint
   conditionally; this predicate only keeps it off errors that clearly are not
   connection failures.
   ═════════════════════════════════════════════════════════════════════ */
(function () {
  "use strict";

  const CONNECT_FAILURE =
    /typo in the url or port|unable to connect|no route to host|ehostunreach/i;

  /**
   * @param {{ message?: unknown, httpStatus?: unknown, isMac?: boolean }} info
   * @returns {boolean} true when the Local Network hint should be shown.
   */
  function shouldHint(info) {
    if (!info || !info.isMac) return false;
    // An HTTP status means TCP connected — the permission is not the problem.
    if (info.httpStatus) return false;
    if (typeof info.message !== "string") return false;
    return CONNECT_FAILURE.test(info.message);
  }

  window.LanErrorHint = { shouldHint };
})();
