// Loaded blocking in <head> on every page: marks the entrance motion before first paint.
// A file instead of an inline script, so the Content-Security-Policy needs no 'unsafe-inline'.
document.documentElement.classList.add("m-enter");
setTimeout(() => document.documentElement.classList.add("m-enter-done"), 700);
