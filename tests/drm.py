# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
"""Gate G2, part 1: does this build get Widevine? Fetches the CDM the way the
browser does (Mozilla's GMP update service), then asks a page for
`com.widevine.alpha`. Part 2 (Netflix and Spotify playing, signed in) is the
owner's.

    python3 tests/drm.py <browser binary>
"""

import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))
from marionette import Browser  # noqa: E402

PREFS = {"media.eme.enabled": True, "media.gmp-widevinecdm.enabled": True,
         "media.gmp-widevinecdm.visible": True, "media.gmp-manager.updateEnabled": True}


def main():
    res = {}
    with Browser(sys.argv[1], headless=True, prefs=PREFS) as b:
        t0 = time.time()
        res["install"] = b.chrome_async("""
          const done = arguments[arguments.length - 1];
          const { GMPInstallManager } = ChromeUtils.importESModule('resource://gre/modules/GMPInstallManager.sys.mjs');
          new GMPInstallManager().simpleCheckAndInstall().then(
            r => done({ ok: true, result: JSON.stringify(r).slice(0, 300) }),
            e => done({ ok: false, error: String(e && (e.message || e.type || e)) }));""", timeout=180000)
        res["install_s"] = round(time.time() - t0, 1)
        res["cdm"] = b.chrome("""
          return { version: Services.prefs.getStringPref('media.gmp-widevinecdm.version', ''),
                   enabled: Services.prefs.getBoolPref('media.gmp-widevinecdm.enabled', false) };""")
        b.navigate("https://example.com/")
        time.sleep(2)
        b.context("content")
        res["eme"] = b.send("WebDriver:ExecuteAsyncScript", {"script": """
          const done = arguments[arguments.length - 1];
          const cfg = [{ initDataTypes: ['cenc'],
            videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"' }],
            audioCapabilities: [{ contentType: 'audio/mp4; codecs="mp4a.40.2"' }] }];
          navigator.requestMediaKeySystemAccess('com.widevine.alpha', cfg)
            .then(a => a.createMediaKeys().then(() => done('widevine ok: ' + a.keySystem)))
            .catch(e => done('no widevine: ' + e.name + ' ' + e.message));""",
            "args": [], "scriptTimeout": 60000})
    print(json.dumps(res, indent=1))


if __name__ == "__main__":
    main()
