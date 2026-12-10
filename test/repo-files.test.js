const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// 이 저장소에는 2026-03 에 올라온 옛 앱의 Firebase 배포 파일이 있었다. 여기서 firebase deploy 를 하면 운영 앱의
// 보안 규칙과 호스팅을 옛 내용으로 덮어쓴다. 규칙과 배포는 habitschool 저장소에서만 한다.
test('the chatbot repo holds no Firebase deploy files for the app project', () => {
    for (const name of ['firebase.json', '.firebaserc', 'firestore.rules', 'firestore.indexes.json', 'storage.rules', 'database.rules.json']) {
        assert.equal(fs.existsSync(path.join(__dirname, '..', name)), false, `${name} must stay out of this repo`);
    }
});

// 옛 앱 화면은 GitHub Pages 로 열려 있었고 운영 Firebase 를 가리켰다. 지금은 앱으로 보내는 페이지만 둔다.
test('the old app pages only lead to the live app', () => {
    const root = path.join(__dirname, '..');
    for (const name of ['admin.html', 'js', 'manifest.json', 'styles.css']) {
        assert.equal(fs.existsSync(path.join(root, name)), false, `${name} must stay out of this repo`);
    }
    for (const [name, target] of [['index.html', 'https://habitschool.web.app/'], ['tokenomics.html', 'https://habitschool.web.app/tokenomics']]) {
        const html = fs.readFileSync(path.join(root, name), 'utf8');
        assert.ok(html.includes(`location.replace('${target}' + location.search + location.hash)`), name);
        assert.doesNotMatch(html, /firebase/i);
    }
});
