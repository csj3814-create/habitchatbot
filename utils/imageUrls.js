/**
 * utils/imageUrls.js
 * 회원이 보낸 사진 주소 검증 (SSRF 방지)
 */

const ALLOWED_IMAGE_HOSTS = [
    'k.kakaocdn.net',
    'mud-kage.kakao.com',
    'dn-m.talk.kakao.com',
    'img1.kakaocdn.net',
    'firebasestorage.googleapis.com'
];

/**
 * 카카오/Firebase 이미지 URL 검증 (SSRF 방지)
 */
function isAllowedImageUrl(url) {
    try {
        const parsed = new URL(url);
        return parsed.protocol === 'https:' &&
            ALLOWED_IMAGE_HOSTS.some(host =>
                parsed.hostname === host || parsed.hostname.endsWith('.' + host)
            );
    } catch {
        return false;
    }
}

module.exports = { isAllowedImageUrl };
