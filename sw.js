// 옛 앱(2026-03, GitHub Pages)의 서비스 워커가 남은 브라우저는 저장해 둔 옛 화면을 계속 연다.
// 저장한 화면을 지우고 스스로 물러난 뒤, 열려 있는 화면을 다시 불러 지금 앱으로 가게 한다(index.html).
self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
    event.waitUntil((async () => {
        // 같은 주소(csj3814-create.github.io)를 쓰는 다른 페이지의 저장소는 건드리지 않는다.
        const names = await caches.keys();
        await Promise.all(names.filter((name) => name.startsWith('habitschool-')).map((name) => caches.delete(name)));
        await self.registration.unregister();
        const pages = await self.clients.matchAll({ type: 'window' });
        await Promise.all(pages.map((page) => page.navigate(page.url).catch(() => null)));
    })());
});
