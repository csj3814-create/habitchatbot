/**
 * 이름 칸에 메일 주소가 든 회원이 있다(메일로 가입하고 이름을 정하지 않은 계정). 로그인하는 주소이므로
 * 단톡방이나 공개 페이지에 이름으로 쓰지 않는다.
 */
function hasEmailAddress(value) {
    return /[^\s@]+@[^\s@]+\.[^\s@]+/.test(String(value || ''));
}

module.exports = { hasEmailAddress };
