/**
 * Express 의 trust proxy 설정. 요청자 IP(req.ip)를 찾을 때 어느 중간 서버를 건너뛸지 정한다.
 *
 * Render 로 오는 요청은 Cloudflare 와 Render 로드밸런서를 거쳐, X-Forwarded-For 가 이렇게 온다
 * (https://github.com/johnbeynon/header-test, 2026-12-10 확인):
 *   [요청자가 넣은 가짜 주소,] 요청자, Cloudflare, Render 내부(10.x)
 * 예전처럼 맨 뒤 하나만 보면(trust proxy 1) 모든 사람이 내부 주소 몇 개로 묶여 IP당 제한을 나눠 쓴다.
 *
 * Express 는 앱에 붙은 주소(hop 0)부터 거꾸로 이 함수에 묻고, 처음 false 가 나온 주소를 req.ip 로 쓴다.
 * 아는 주소라도 PROXY_HOPS 까지만 건너뛴다. 더 건너뛰면 Cloudflare 안에서 보내는 사람(Workers)은 자기 주소까지
 * 건너뛰게 해 가짜 주소로 제한을 피한다. 맨 앞을 믿는 `trust proxy: true` 로 바꿔도 안 된다.
 */

const proxyaddr = require('proxy-addr');

// 앱에 바로 붙은 주소, Render 내부, Cloudflare. 네 번째가 요청자다.
const PROXY_HOPS = 3;

// https://www.cloudflare.com/ips/ 에서 2026-12-10 에 옮겼다. 새 대역이 생기면 그 대역을 거친 요청자끼리만 묶인다.
const CLOUDFLARE_RANGES = [
    '173.245.48.0/20',
    '103.21.244.0/22',
    '103.22.200.0/22',
    '103.31.4.0/22',
    '141.101.64.0/18',
    '108.162.192.0/18',
    '190.93.240.0/20',
    '188.114.96.0/20',
    '197.234.240.0/22',
    '198.41.128.0/17',
    '162.158.0.0/15',
    '104.16.0.0/13',
    '104.24.0.0/14',
    '172.64.0.0/13',
    '131.0.72.0/22',
    '2400:cb00::/32',
    '2606:4700::/32',
    '2803:f800::/32',
    '2405:b500::/32',
    '2405:8100::/32',
    '2a06:98c0::/29',
    '2c0f:f248::/32'
];

// loopback·linklocal·uniquelocal 은 Express 가 아는 이름으로, 127.x·169.254.x·10.x 같은 내부 주소다.
const isProxyAddress = proxyaddr.compile(['loopback', 'linklocal', 'uniquelocal', ...CLOUDFLARE_RANGES]);

function trustProxy(address, hop) {
    // 앱에는 Render 를 거쳐야만 붙을 수 있으므로 hop 0 은 주소를 보지 않는다.
    return hop === 0 || (hop < PROXY_HOPS && isProxyAddress(address));
}

module.exports = { trustProxy };
