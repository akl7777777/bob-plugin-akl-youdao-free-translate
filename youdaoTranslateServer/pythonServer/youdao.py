import json
import requests
import subprocess
from functools import partial
from flask import Flask, request

subprocess.Popen = partial(subprocess.Popen, encoding="utf-8")
import execjs

app = Flask(__name__)

# 有道网页版接口已改为动态密钥: 先请求 /webtranslate/key 换取 secretKey/aesKey/aesIv
# 再用 secretKey 对翻译请求签名, 最后用 aesKey/aesIv 解密响应
JS_CODE = '''
const crypto = require('crypto');
const CLIENT = 'fanyideskweb', PRODUCT = 'webfanyi', POINT_PARAM = 'client,mysticTime,product';

function md5Hex(e) {
    return crypto.createHash('md5').update(e.toString()).digest('hex');
}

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
    // 响应是 URL-safe base64
    const base64 = data.replace(/-/g, '+').replace(/_/g, '/');
    const key = Buffer.alloc(16, crypto.createHash('md5').update(aesKey).digest());
    const iv = Buffer.alloc(16, crypto.createHash('md5').update(aesIv).digest());
    const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
    let s = decipher.update(base64, 'base64', 'utf-8');
    return s + decipher.final('utf-8');
}
'''

KEY_URL = 'https://dict.youdao.com/webtranslate/key'
TRANSLATE_URL = 'https://dict.youdao.com/webtranslate'
KEY_GETTER_KEYID = 'webfanyi-key-getter-2025'
KEY_GETTER_SECRET = 'yU5nT5dK3eZ1pI4j'

HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Cookie': 'OUTFOX_SEARCH_USER_ID=-198948307@211.83.126.235; OUTFOX_SEARCH_USER_ID_NCOO=976405377.6815147',
    'Referer': 'https://fanyi.youdao.com/'
}


@app.route('/youdaoTranslate', methods=['POST'])
def youdaoTranslate():
    data = request.json or {}
    translate_words = data.get('text', '')
    source_lang = 'auto'
    target_lang = 'auto'
    ctx = execjs.compile(JS_CODE)

    # 1. 获取动态密钥(3分钟有效, 每次请求重新获取)
    key_params = ctx.call('signParams', KEY_GETTER_SECRET)
    key_params['keyid'] = KEY_GETTER_KEYID
    key_resp = requests.get(KEY_URL, params=key_params, headers=HEADERS).json()
    if key_resp.get('code') != 0 or 'data' not in key_resp:
        return {'code': key_resp.get('code'), 'msg': key_resp.get('msg', '获取翻译密钥失败')}
    key_info = key_resp['data']

    # 2. 用 secretKey 签名后请求翻译
    body = ctx.call('signParams', key_info['secretKey'])
    body.update({
        'i': translate_words,
        'from': source_lang,
        'to': target_lang,
        'useTerm': 'false',
        'dictResult': 'true',
        'keyid': 'webfanyi',
        'noCheckPrivate': 'false'
    })
    headers = dict(HEADERS)
    headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8'
    results = requests.post(TRANSLATE_URL, data=body, headers=headers)

    # 3. 解密响应
    fanyi = json.loads(ctx.call('decode', results.text, key_info['aesKey'], key_info['aesIv']))
    if 'translateResult' in fanyi:
        for paragraph in fanyi['translateResult']:
            s = ''
            for item in paragraph:
                s += item['tgt']
            print(s)
    return fanyi


if __name__ == '__main__':
    app.run(host='0.0.0.0', port=9527)
