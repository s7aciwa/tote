// Loaded blocking in <head> on the landing page only: the kit's early marks for the moments
// (.mo-js now, .mo-safe after 2.5 s as a fallback that shows everything).
document.documentElement.classList.add("mo-js");
setTimeout(() => document.documentElement.classList.add("mo-safe"), 2500);
