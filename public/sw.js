// Desktop notifications only. Nothing is cached, so the app itself always loads fresh.
const LOGO = "/icon-192.png";
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let n = {};
  try { n = event.data ? event.data.json() : {}; } catch { /* shown with the default text */ }
  event.waitUntil(self.registration.showNotification(n.title || "Quiqshift", {
    body: n.body || "", icon: LOGO, tag: n.id || undefined, renotify: !!n.id, data: { href: n.href, id: n.id },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const { href, id } = event.notification.data || {};
  // Only pages of this app.
  const url = new URL(typeof href === "string" ? href : "/schedule", self.location.origin);
  if (url.origin !== self.location.origin) return;
  if (id) url.searchParams.set("n", id); // lets the page mark it as read
  event.waitUntil((async () => {
    const tabs = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const tab of tabs) {
      try { await tab.focus(); await tab.navigate(url.href); return; } catch { /* try the next one */ }
    }
    await self.clients.openWindow(url.href);
  })());
});
