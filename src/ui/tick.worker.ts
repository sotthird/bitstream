/** A clock of its own: browsers slow a hidden page's timers right down, but not a worker's. */
setInterval(() => postMessage(null), 1000);
