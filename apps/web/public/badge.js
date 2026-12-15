/* "Made with Podway" badge (openspec/specs/preview "Made with Podway badge"). Added by the Podway
 * gateway to a public pod site's HTML pages. Self-contained: a closed shadow root on a host element in
 * the browser top layer, so the site's CSS and stacking cannot hide or restyle it. Sends nothing
 * anywhere; "Hide this badge" is remembered in this site's own localStorage. */
(function () {
  "use strict";
  var w = window, d = document, KEY = "podway-badge-hidden";
  if (w.top !== w || w.__podwayBadge) return; // never in an iframe, never twice
  w.__podwayBadge = 1;
  try { if (w.localStorage.getItem(KEY)) return; } catch (e) {}
  var ORIGIN = "https://podway.io";
  try { ORIGIN = new URL(d.currentScript.src).origin; } catch (e) {}

  var GAP = 16, RIGHT = "right", LEFT = "left";
  var host = d.createElement("podway-badge");
  var hidden = false, reattached = 0, side = RIGHT, lift = 0;

  /** Px to lift the badge by: a site's `--podway-badge-offset` on :root wins; else the height of a
   * fixed/sticky bar anchored to the viewport bottom (a phone tab bar) + 8px; else 0. */
  function bottomBar() {
    var vw = d.documentElement.clientWidth || w.innerWidth, vh = w.innerHeight, top = vh;
    var css = parseFloat(getComputedStyle(d.documentElement).getPropertyValue("--podway-badge-offset"));
    if (css >= 0) return css;
    // ponytail: 3 samples along the bottom edge; a bar that only spans a part between them is missed.
    for (var i = 0; i < 3; i++) {
      var els = d.elementsFromPoint(8 + i * (vw - 16) / 2, vh - 1);
      for (var j = 0; j < els.length; j++) {
        var el = els[j];
        if (el === host || el === d.body || el === d.documentElement) continue;
        var pos = getComputedStyle(el).position, r = el.getBoundingClientRect();
        // Anchored to the bottom and bar-sized (a full-screen overlay is not a bar).
        if ((pos === "fixed" || pos === "sticky") && r.bottom >= vh - 2 && r.height < vh / 3 && r.top < top) top = r.top;
      }
    }
    return top < vh ? vh - top + 8 : 0;
  }

  function place() {
    var other = side === RIGHT ? LEFT : RIGHT;
    host.setAttribute("style", [
      "all:initial", "position:fixed", "z-index:2147483647", "inset:auto", "margin:0", "padding:0",
      "border:0", "background:transparent", "overflow:visible", "width:auto", "height:auto",
      "display:block", "visibility:visible", "opacity:1", "transform:none", "pointer-events:auto",
      side + ":" + GAP + "px", other + ":auto", "top:auto",
      // A bar's own height already holds the safe area; the plain corner adds it.
      lift ? "bottom:" + lift + "px" : "bottom:calc(" + GAP + "px + env(safe-area-inset-bottom, 0px))"
    ].join("!important;") + "!important");
    wrap.className = "wrap " + side;
  }

  /** Top layer when the browser has popovers (above every z-index); else max z-index, last in DOM. */
  function show() {
    try { if (host.showPopover && !host.matches(":popover-open")) host.showPopover(); } catch (e) {}
  }

  /** A site's own fixed/sticky widget (chat bubble...) where the badge would sit: use the other corner. */
  function collides() {
    var vw = d.documentElement.clientWidth || w.innerWidth, vh = w.innerHeight;
    // The pill's would-be centre and both ends (it is ~165 x 30 px).
    for (var x = 15; x <= 150; x += 67) {
      var el = d.elementFromPoint(vw - GAP - x, vh - (lift || GAP) - 15);
      for (; el && el !== d.body && el !== d.documentElement; el = el.parentElement) {
        var pos = getComputedStyle(el).position;
        // ponytail: a fixed element wider than half the screen (an app shell, a full-width bar) is not a
        // corner widget - moving sides would not help. Checked once at load; a widget that loads later is not seen.
        if ((pos === "fixed" || pos === "sticky") && el.getBoundingClientRect().width < vw / 2) return true;
      }
    }
    return false;
  }

  host.setAttribute("popover", "manual");
  var root = host.attachShadow({ mode: "closed" });
  root.innerHTML =
    "<style>" +
    ":host{all:initial}" +
    "*{box-sizing:border-box;font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;margin:0}" +
    "[hidden]{display:none!important}" +
    ".wrap{display:flex;flex-direction:column;gap:8px}.right{align-items:flex-end}.left{align-items:flex-start}" +
    "button{font:inherit;cursor:pointer;border:0}" +
    ":focus-visible{outline:2px solid #60a5fa;outline-offset:2px}" +
    ".pill{display:flex;align-items:center;gap:7px;background:#0b1220;color:#fff;border-radius:999px;" +
    "padding:7px 12px 7px 10px;font-size:12.5px;font-weight:500;line-height:1;box-shadow:0 0 0 1px rgba(255,255,255,.22),0 4px 14px rgba(0,0,0,.25)}" +
    ".pill svg{width:17px;height:15px;display:block}" +
    // Phones: icon only (a 31x29 target); tapping opens the card, which says what it is.
    "@media (max-width:480px){.pill{padding:7px}.pill span{display:none}}" +
    ".card{width:min(290px,calc(100vw - 32px));background:#fff;color:#111827;border:1px solid #e5e7eb;" +
    "border-radius:14px;box-shadow:0 12px 32px rgba(0,0,0,.22);padding:14px;font-size:13px;line-height:1.45;text-align:left}" +
    ".card h2{font-size:14.5px;font-weight:600;margin-bottom:4px}.card p{color:#4b5563;margin-bottom:10px}" +
    "input{display:block;width:100%;font:inherit;color:#111827;background:#fff;border:1px solid #d1d5db;" +
    "border-radius:8px;padding:8px 10px;margin-bottom:8px}" +
    ".go{display:block;width:100%;background:#005cfd;color:#fff;border-radius:8px;padding:9px;font-weight:600}" +
    ".go:hover{background:#004ad0}" +
    ".hide{display:block;margin:8px auto 0;background:none;color:#6b7280;font-size:11.5px;text-decoration:underline}" +
    "@media (prefers-reduced-motion:no-preference){.card{animation:pw-in .16s ease-out}" +
    "@keyframes pw-in{from{opacity:0;transform:translateY(6px)}}}" +
    "</style>" +
    "<div class='wrap'>" +
    "<div class='card' role='dialog' aria-labelledby='pw-t' hidden>" +
    "<h2 id='pw-t'>This site runs on a Podway pod</h2>" +
    "<p>An AI employee built it and keeps it running 24/7. Hire your own: $4 a month for the computer, on your own Claude plan. First one free.</p>" +
    "<input type='text' maxlength='300' aria-label='What should your employee do?' placeholder='What should your employee do?\u2026'>" +
    "<button type='button' class='go'>Hire yours \u2192</button>" +
    "<button type='button' class='hide'>Hide this badge</button>" +
    "</div>" +
    "<button type='button' class='pill' aria-expanded='false' aria-label='Made with Podway'>" +
    "<svg viewBox='312 209 634 538' aria-hidden='true' fill='#fff' fill-rule='evenodd'>" +
    "<path d='M468,320C476,304 486,290 498,277C516,259 537,246 561,238C573,234 585,232 598,230C619,227 639,231 659,237C676,242 692,250 706,261C716,269 726,280 735,290C744,300 750,311 755,323C757,328 758,332 759,336C769,337 778,338 787,339C794,340 800,343 807,345C819,351 830,359 839,368C850,379 857,391 863,404C868,418 873,432 872,446C872,447 873,449 874,449C892,461 906,476 915,495C921,507 925,520 926,533C928,551 926,568 921,585C915,602 905,617 892,630C881,641 868,650 852,655C846,657 845,656 845,650C845,615 845,580 845,544C845,529 841,515 833,502C827,493 819,487 809,481C798,475 787,468 776,461C759,451 743,442 726,432C709,421 691,411 673,400C660,392 647,386 631,385C616,385 602,390 588,398C574,407 559,415 545,423C532,431 519,439 506,447C492,456 478,464 464,473C453,479 442,486 432,494C424,500 419,510 416,520C414,529 411,538 411,547C411,580 411,613 411,646C411,648 411,650 410,654C402,648 395,644 389,639C375,628 364,616 355,602C345,586 338,569 334,550C330,534 330,517 332,501C333,488 338,475 342,462C347,447 355,435 364,422C377,405 392,391 410,380C422,373 434,368 447,367C454,366 455,364 457,357C460,345 464,333 468,320z'/><path d='M471,729C467,727 462,726 459,723C447,715 442,704 442,689C442,646 442,603 442,560C442,554 442,549 442,542C444,541 444,539 445,538C445,538 444,538 444,537C443,538 443,538 442,539C442,538 443,536 443,534C445,533 446,531 447,530C450,522 455,515 462,511C475,503 488,495 502,487C520,476 538,465 556,454C570,446 584,438 598,430C614,420 632,417 650,426C663,432 675,440 688,447C692,450 697,452 702,454C702,454 702,454 702,454C704,456 705,457 706,458C715,463 723,468 732,473C752,485 771,497 791,509C801,515 809,523 811,535C812,539 813,543 814,547C814,548 814,550 814,552C814,553 814,553 814,553C814,554 814,554 814,555C813,559 811,563 815,566C815,609 815,651 815,694C815,699 811,705 809,711C807,712 806,712 805,713C797,722 788,727 776,727C678,727 580,727 482,727C479,727 477,726 475,726C473,727 472,728 471,729M517,537C515,543 516,549 522,554C527,558 532,561 537,565C552,576 567,586 583,598C580,600 578,601 575,603C557,616 540,629 522,642C515,646 514,654 518,660C523,666 531,668 538,663C542,660 547,657 552,653C571,639 591,625 610,610C619,604 619,593 611,585C610,584 609,583 607,582C584,565 561,548 538,531C531,526 522,527 517,537M630,669C632,676 636,679 643,679C670,679 697,679 725,679C730,679 735,676 737,671C741,661 734,651 724,651C698,651 671,651 645,651C633,651 628,657 630,669z'/></svg><span>Made with Podway</span></button>" +
    "</div>";
  var wrap = root.querySelector(".wrap"), pill = root.querySelector(".pill"), card = root.querySelector(".card");
  var input = root.querySelector("input");

  function toggle(open) {
    card.hidden = !open;
    pill.setAttribute("aria-expanded", String(open));
    if (open) input.focus();
  }
  function hire() {
    // /business has no prefill parameter yet, so the typed text is not sent (just ref + site).
    w.open(ORIGIN + "/business?ref=badge&site=" + encodeURIComponent(location.hostname), "_blank", "noopener");
  }
  pill.addEventListener("click", function () { toggle(card.hidden); });
  root.querySelector(".go").addEventListener("click", hire);
  input.addEventListener("keydown", function (e) { if (e.key === "Enter") hire(); });
  root.querySelector(".hide").addEventListener("click", function () {
    hidden = true;
    try { w.localStorage.setItem(KEY, "1"); } catch (e) {}
    mo.disconnect();
    host.remove();
  });
  root.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && !card.hidden) { toggle(false); pill.focus(); }
  });
  d.addEventListener("click", function (e) {
    if (!card.hidden && e.composedPath().indexOf(host) < 0) toggle(false);
  });

  // Re-attach if the page removes it (an SPA swapping the document's children), debounced, and
  // capped so a page that keeps removing it can never put us in a loop.
  var pending = 0;
  var mo = new MutationObserver(function () {
    if (pending || hidden || host.isConnected) return;
    pending = setTimeout(function () {
      pending = 0;
      if (hidden || host.isConnected || ++reattached > 20) return;
      d.documentElement.appendChild(host);
      show();
    }, 50);
  });

  function relift() {
    var l = bottomBar();
    if (l !== lift) { lift = l; place(); }
  }

  function start() {
    lift = bottomBar();
    side = collides() ? LEFT : RIGHT;
    place(); // decided before the badge is ever on screen
    d.documentElement.appendChild(host); // not <body>: a body re-render or transform cannot trap it
    show();
    mo.observe(d.documentElement, { childList: true });
    // A bar that renders late, or a rotation: re-check, cheaply, on these only.
    w.addEventListener("resize", relift);
    w.addEventListener("orientationchange", relift);
    if (d.readyState === "complete") setTimeout(relift, 1000);
    else w.addEventListener("load", function () { setTimeout(relift, 1000); });
  }
  if (d.body) start(); else d.addEventListener("DOMContentLoaded", start);
})();
