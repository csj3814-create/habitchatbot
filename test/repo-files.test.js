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
