const crypto = require('crypto');

// 有道网页版接口已改为动态密钥:
// 1. 请求 https://dict.youdao.com/webtranslate/key 换取 secretKey / aesKey / aesIv
// 2. 用 secretKey 对翻译请求签名
// 3. 用 aesKey / aesIv 解密响应(URL-safe base64 -> AES-128-CBC)
const CLIENT = 'fanyideskweb';
const PRODUCT = 'webfanyi';
const POINT_PARAM = 'client,mysticTime,product';

function md5Hex(e) {
    return crypto.createHash('md5').update(e.toString()).digest('hex');
}

// key 为 /webtranslate/key 返回的 secretKey
function signParams(key) {
    const mysticTime = (new Date).getTime();
    return {
        sign: md5Hex('client=' + CLIENT + '&mysticTime=' + mysticTime + '&product=' + PRODUCT + '&key=' + key),
        client: CLIENT,
        product: PRODUCT,
        appVersion: '12.0.0',
        vendor: 'web',
        pointParam: POINT_PARAM,
        mysticTime: mysticTime,
        keyfrom: 'fanyi.web',
        mid: 1,
        screen: 1,
        model: 1,
        network: 'wifi',
        abtest: 0,
        yduuid: 'abcdefg'
    };
}

function decode(data, aesKey, aesIv) {
    if (!data) {
        return null;
    }
    const base64 = data.replace(/-/g, '+').replace(/_/g, '/');
    const key = Buffer.alloc(16, crypto.createHash('md5').update(aesKey).digest());
    const iv = Buffer.alloc(16, crypto.createHash('md5').update(aesIv).digest());
    const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
    let s = decipher.update(base64, 'base64', 'utf-8');
    return s + decipher.final('utf-8');
}
