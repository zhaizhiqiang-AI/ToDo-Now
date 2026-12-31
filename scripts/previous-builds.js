'use strict';

// 既有交付物的只读记录。只有原目录、原应用树均匹配时才按历史源码摘要对照。
// 新构建、临时解压和新标签始终逐字节核对当前工程。
const path = require('node:path');
const dist = path.resolve(__dirname,'../dist');
const beforeDaily = {
  "main.js": "39d8291e2b9dfb8be69863b44bc710f33a709749f6a6d79d144eb6ad8e144cd0",
  "preload-island.js": "076b764a2674a1c4ffa25e1c423a96b18b704f4eead2b876a450694697212c74",
  "main/usage.js": "ed11d502ad73ba075b97ef5a8a2f834c32aa11b63e5074ffa1724a627866e038",
  "renderer/model.mjs": "4563285916389934216daa51029df5c3bde2ca0ca7eee7522210948206a28c77",
  "renderer/adapter-views.mjs": "d4b6562a88cb9c4dd3b75f4f3c5236997a5def3d57031aeb34fbed071f9c1999",
  "renderer/clip-view.mjs": "84c9c584ce33dea6353ce780852250f4b118de22ce61849d16ace121475dc8fd",
  "renderer/island.html": "0c6e708bb402d5229c34fa3535524adb2497f78ba3596a682f0c8f6d20651477",
  "renderer/island.js": "96e825d5bf47e1b2c12f312832fa8b79eec6140d6dd1c2917575a992b07ae476",
  "renderer/preview.css": "53a0df7aaaf22439cc01aeb99efc4e561e06b67e4fa1e35a0d42520fc7705fe8",
  "tests/adapters-check.js": "961d451b28c40b32eac2f1ee841b84114a1c876b5c09352fc0666019654492c6",
  "tests/capture-check.js": "71894d9bcb3085e970510191291988d33be7818f5b0eb820725b59d22612748f",
  "tests/smoke.js": "b43f3159caa231e9fc029895330055c1ccc2c1094e35720ffb17a36485d7fc76"
};
const daily = {
  "renderer/clipboard-store.js": "13936f6153087ddac29006b1af147385a2e7fc17cc9457ecbf1ea3fed9925b66",
  "renderer/clip-view.mjs": "c6b46acdf4e9dffb7d7b504074c283064d9c4a246ed13b6dc3db0d53e3270e44",
  "main/clipboard-capture.js": "bc5fb9c0bfbc9986884486020c80d447e986304e48e6dfc801eb8bdec62360fe",
  "tests/capture-check.js": "17183a57f20e16ce4cb2e99cd404797ac9a87c195246b5516b4395f45723536f",
  "main/usage-hook.js": "f7349cadf14f95ea2e00ec76dcb16b007217fea9fac2f8018d977595dce1e995",
  "renderer/island.html": "d116cc2e9acba34177e9201cee7a35ba18733f3791af3140bdcb633b87bca7a4",
  "renderer/island.js": "e1cdd4cb179f7d0813ffa562a254ef2ca9992f1c625b9df12f850213e3cc7c39",
  "tests/adapters-check.js": "99280eee757a2234160b7f4548b9d862af3dec2c4f3bda1c063d6a9c3ae28e48"
};
const oldUsageSource='f9421a1eb0bc912787b56d5ca33507ffc34bc8d8a29649ecc8c765ed37c977a1';
const daily2 = {
  "main/usage.js": "042abea43e4d0d0c465720eaec843f38b993e1ba795631ea697142d86bbcaca3",
  "main/usage-feed.js": "e9085617a6f6f6d48d02505e92ff11c093dbfdfd277a892614772aa8d40ae01c",
  "main/usage-hook.js": "f546d0f4fa50101e7c86e243a1fdc982fe38752d39b77dd3e9c7609435e5c302",
  "renderer/island.html": "911cb96b7006d11de8e6c8d928d6444df0e6193a1064195a18446419e7e00c24",
  "renderer/island.js": "8feebe71231551bec6e3987d47fd48efd37635a9cb442dbcc47d23619b1cb32d",
  "renderer/preview.css": "2864344dd178beaf8ee43a59468546d1c842cef9f12cca532f3fbf9bcb000525",
  "renderer/model.mjs": "f267b026b89b7f20be6bd88b3df3a7d577cf0146307da032bd6602d3024b1830",
  "renderer/adapter-views.mjs": "1444e2156206e6e70e22a7d0f324a695a32a4c9e4d0996f6980d381c4483eb1e",
  "tests/adapters-check.js": "e3f5e27131b6d7638a17a65798c6bcb7ae1d150e42fc337d4b2ca5b80549f738"
};
const relayUsageSource='dd02ff981d272a1e36dd6f5a482ed95be6e2c7c987712be60b9f8c18c0f5be0e';
const daily3 = {
  "main.js": "5d9d350a9acdb53c81d7d63800b070e5fac773eb573714048bcf35d5e23da58a",
  "preload-island.js": "43234ff90681dc27acdabac535ffa02764d46ddfcd2319fb866f45fb976c5ad9",
  "main/usage-input.js": "77d162436275d6bba6a5602039cdea406e64a75f338d3a625b9521ee28b43230",
  "main/usage.js": "830ce7b572fe840e234e426cb2722c3b786beb16a58b53d22d1bd1a7531b6273",
  "renderer/model.mjs": "5322a79167598d4f4c6ca77b1d987b3dbb538cc7c949efe2fa4a6b63dc26dc89",
  "renderer/island.html": "14c69ea03acc4f536aec064f517dc895a7243e426db128b5098a4613e9d26a65",
  "renderer/island.js": "a9c33a1478dee4081c70db3c7290fb1f38e12f5e3819ab3ec1843d8ca8af010d",
  "renderer/preview.css": "830e20a419367d7e6c018e23d93920aa19d9f3164112a73668bcf6afa2b747e5",
  "tests/adapters-check.js": "9cd3936285c78f172ac41a487ec37154ca089391260349f213f82b0a7841d3fe"
};
const daily4 = {
  "main.js": "62005504e3d2a461f84f7c3c7fcce55ff50098715964c64636033177c5894c8b",
  "preload-island.js": "e070e9fee2bb89a1293cf95995b80d25bd7a2a1d3b202bf248eb3efef22f81e0",
  "renderer/island.html": "69baa5980d883fc5a25ba795496268cb3786dfbf0762f1f7bd5abc7fc987ebcc",
  "renderer/island.js": "a8416afa7619f6cb0c01533875b7f8639538368de7b8a8d441d30c5ab7f26a56",
  "renderer/preview.css": "33b1009dc8d38a97389054c0082fa2a51222157ec59d1df6496d025ba4644e5d",
  "renderer/model.mjs": "55601e87139991050df6f0c19199d53c4b34eed479ad9849d6595aa163df84ba",
  "tests/adapters-check.js": "30b5ffc565654671a1175aed21cf690a0f3a7915d93fbed9254d79f748a75f5c"
};
const daily5 = {
  "main.js": "900a53ef594808c2224f2b74d79a005c36345cd56b0247fde2269ca216c56217",
  "preload-island.js": "36e62db18f7bbeb335ab82d598fb436c096e6fd52e4d8ce93d20679eae7ee4d7",
  "main/usage.js": "3adff0749ffe3f90cba469b4832ec31dd599f089f30384396de6f04a2c1e3226",
  "main/usage-hook.js": "572c6315f2583e15e80775f8ceee8ace3f78424afa3bbc36a7ad01229292a2e9",
  "main/usage-input.js": "fab96daad4b175b17119dfe0d4232c6943c43a5b1e5a574df4e6e22871d64801",
  "renderer/adapter-views.mjs": "9541bd4e1db05b960290052c678501c6bc331da756a52d814ef72933c8023d4f",
  "renderer/island.html": "cbd6202bcbab6f7707d664f87047c8fb32eeb4cc585205ee23333b6b62d71931",
  "renderer/island.js": "046ec0dca6bc3e5e05dc37f3b9a2ef08026347d895cb9675f04de5ebc3e67298",
  "renderer/model.mjs": "0d2256294aecde1042a97591329a4b43ec9288a7d12a1bfb36270324c2b77ea9",
  "renderer/preview.css": "e92a41f63c500b769e252588ee83553003fd2384b7ad5036d4a2d3b61eb97024",
  "tests/adapters-check.js": "9fc8baa3972413f4c0da0d2da778dbee5e2e10d8be7b36abae0c48ae9f23ccbb"
};
const daily6 = {
  "tests/smoke.js":"ea257f609c517f15df226898a74788c42643b4cd7805d50ed9a7d6804304026c",
  "main.js": "8467551e8804c71b975d7d43fda540bffaf94a3159a9e2deddff907ce5c22668",
  "preload-island.js": "3bdd9b23bf5445058ca2de1bd2a1f35493b68cc6ec2781b5910b64c7d295378c",
  "renderer/island.html": "da0d65f8c07ee3994d9435b83aa0d3b1ed6f695ecdb2bc1110b53963e8ed3054",
  "renderer/island.js": "38058f869e045e60cd3693b66f5c9ccddf07951c5ab795e8608055db845f27eb",
  "renderer/preview.css": "d3df78f01cb2d9043a122633f2e6564b9eebbac04b3a2f30a94977815f93bf2e",
  "tests/adapters-check.js": "d683b8319eec7b8cb360544d864ec2f878ea0cf4590332bb4fa7ea0bf3a6d878"
};
const daily7 = {
  "main/claude-connection.js": "a075d59e147a52385872f439f95e6d41b6dceb7d1cf1fe5295c3f97b28eff7f1",
  "main.js": "c8edb730988e72e449c864bc0f061121257a10ea53ae46cb0dc72fe40a7a08de",
  "preload-island.js": "e0cd0f183bb9c6aeb31739ace79be51f1aad1705149d3e6e43e7ca6a3249b3f5",
  "renderer/island.html": "df8c992ce2786645f3a04743fb0840cfeb7c337d480806cbeae5041edc61d814",
  "renderer/island.js": "58280c4febf3494387bd4c6811a7f9acfae3a0aa8ff0f925316178d53af3aaf5",
  "renderer/preview.css": "dced756f0f7f3b0ae1df30065b8762fec3fe0be4700d941387e1ef8d1a3ad15a"
};
// 第八版固定全部打包输入。此前各版从此清单按版本向前覆盖变更项。
const daily8 = {
  "main/claude-share.js": "7262001f5d5ded6022d93aa3f4a48900e726b6f840d40216cdb3a4c46ed3c20d",
  "main/claude-connection.js": "a20d7f7e37797d014d24d0847d47a4097ba1f57b14a8de4ff36d9140baca7c27",
  "main/account-query.js": "e9c4ed1fe204181fe02ec98b24b505314544ddb055c902f21696707a0ac51fa9",
  "main/account-window.js": "dd122f4944ee83ea41826a8ce3a5f163e7fa50d52eaf1856d9dfe7f00180cce0",
  "preload-account.js": "e33c2c48b38b28eb5b3ad6c03148c9aa0db23d0340dce999e6f8621c3a60923d",
  "renderer/account.html": "417701338da61e66611764321c1569c09f54c99aeea9f605054ac2056879403c",
  "LICENSE": "7ab44bafe3a01fcb339a41791facd9125e27113b2715ceada87ddaa81ebd0c47",
  "main.js": "9f65a1ac2386333401859c671d3b80d39587afbaef1d3d11ed2fc8ececd0c186",
  "platform.js": "218d98e2a4e51342a577c95174385c9e570d157b9cdb6365e22be3bde1b8641f",
  "preload-island.js": "68661b4da13edcbe9866fbec6461c2864a19ef90fa483f300d2a0acaaaf575ff",
  "native/music-helper.json": "68ce4e3eec09f37b1262492a7f4ccf45cc1ab333a987412773e480ac74d2a3af",
  "main/actions.js": "6d5a5aefe53d12823dbe82b6b4828996d1c6b99d307e625783b723feb41de3a9",
  "main/clip-shortcut.js": "03946e3e681149e212b7ffb41fb6721ec5644820b2772a36b414bc3ea37e88c1",
  "main/clipboard-capture.js": "9ff676860c336016fe53ffc35ebfe475e495003b65ffdc94d463ffda341671e6",
  "main/layout.js": "954fac36c20062fb8a5637384d300a79c478bcd5588d45e0a847fd0417646f89",
  "main/music-control.js": "856a570042a814f566eb486c86274320491e192116a7c1fded5eab5a51ca8abb",
  "main/music-helper.js": "6e57ecf48b9a9abcbb75f5346eb06df3e988645d406ba996501075fa29d97f10",
  "main/music-native.js": "9d720773572504dc3e29ecea4542ce0ddee3054f234f8eea6ef08fd7c5bced2e",
  "main/private-profile.js": "54a95b3cb5952f5f6a55ef6c12338b0d216c3cbbfe0c790213e813fbbcd10e9b",
  "main/routes.js": "6bbee20662dfc2304ad26d9f430f1ab8ad1b501b47c5a56a0953a8c32d8a8ce8",
  "main/system-actions.js": "e0ef17f8f8a414fe615e046bdaba5f109e967d90d3d1843eda15085bf640514f",
  "main/usage.js": "4ce31ba1c3346c4ba47ec4e1f10a2cad6b4f3c8643d19b7b31c5fd1f4b5d9550",
  "main/usage-feed.js": "f170c71ef7ad7572db59e109d565989b6d338bf13757ca61b550126f517652a3",
  "main/usage-hook.js": "8bc58a02e7d4a0b43bb86b39fd173540d2de570c325c4c6d5709f1b85dda7e81",
  "main/usage-input.js": "93669043cad74d5b4033c4b4db40b8804da56c3906a3a18e7dfab7ee3689e465",
  "main/usage-pipe.js": "f10a1265c80342f71924f4666d554d4202f73665c3590e0398962d932d53df1a",
  "renderer/adapter-views.mjs": "f591265698a07737be5d6eacaf47198672809ff82cea7b446e0266b7599b42f3",
  "renderer/agent-usage.mjs": "c7d71074e1e76f096103bb335e64480bcf77d6a3ea36354ff4380782968e91b2",
  "renderer/clip-view.mjs": "4603fa6b09f8c0c3830d692f2d063812a86372a743d6a86ff72f3a1d31e828e3",
  "renderer/clipboard-store.js": "e4ea07b3e791246268846c0218747c10bf75bc670e3af2c9ffebda5db0504072",
  "renderer/island.css": "95588feb7e04dd53175980b8ee727c278bb4fa422faae6059beb63850af554a1",
  "renderer/island.html": "0c07d69334b07c0ed5c176278116126c545d0e22a195056626099b5ad5795a83",
  "renderer/island.js": "ed05993db8d32e6c746bc6e94e4d0fe53e9eeba164ad9773bcc8d7cf3f501517",
  "renderer/local-player.mjs": "672ca796cac97dfaaed99394862bb4b16f61ea25527d0a040a83197835b8cd8f",
  "renderer/model.mjs": "0b15cc4c3534c961a23a2d7df322d8db2b3fb7d7274f5c8ac5091e798e589081",
  "renderer/preview.css": "93484d1b395f602ca6372a0ee1901db9c4a58a547a599988230ce992f256fb4d",
  "tests/action-fixtures.js": "d724e3f2204a79fa249c28c4c87aa7a2cbfbfc093e68e00fe7cd48a61074b94c",
  "tests/clipboard-fixtures.js": "3c5e8572a8ea93a1536e1e037eb5164fd1808e35ebd9a5cece91046a399d267a",
  "tests/smoke.js": "96b163b43b682af35e7f3daea26efbc4e2a7b541235c5f5f1f09589c08217fe1",
  "tests/window-check.js": "35dceb90725ad5e91877bc80b942f446b1ebd7d58bd09a6605977a67cbc7e22f",
  "tests/adapters-check.js": "7a2ea95f0089a264f21d69c1c2c69c58e4a401f4ae295f18e2283732fbac0652",
  "tests/capture-check.js": "0efe179455eee6610b9afc418d7ca39960e98fa1b4edd4a50a41ba4ce6a503ec",
  "native/prebuilt/darwin-arm64/music-send": "75aca6b994fd8620080256d2e9640501cc3e275c4580e346120696d5a5fce37c",
  "assets/ToDo-Now.icns": "54626742bddc7048cd2a7d8f37a2ce3c082d34722eaf67d6345f3e7b3d0aafc7",
  "node_modules/electron/dist/LICENSE": "5154e165bd6c2cc0cfbcd8916498c7abab0497923bafcd5cb07673fe8480087d",
  "node_modules/electron/dist/LICENSES.chromium.html": "4cbde8e3e7b29f451c78a44491fb32e2202884826fef47786a9cda5a36110525",
  "main/staging-profile.js": "fc40f6d31e8048a4cf17d3245c12d9a9f2f3736e6333bea572edff7864a03072",
  "main/staging-entry.js": "1a0e9c667a8df1540a5b47252d2a805477085a22668f3f1e70f2ffaa9a5f811d"
};
// 第九版沿用第八版相同内容的摘要，并固定显示偏好模块与变更的资源。
const daily9 = {
  ...daily8,
  "main/display-preferences.js": "6c00bf67b6afae2f5833d01ff2e07458afb1bf43c6bc61e0c362912bf84b38b5",
  "main/claude-connection.js": "632a692fa23926e237cb64527fa36d7ecc1ebaa928168964b25dcab6fa6f6f07",
  "main/account-window.js": "63b2578ef035ed3cacb37de71419f162fec6cd9598cd9cf93298347416c2fe06",
  "renderer/account.html": "29d3cfae3d837afa90b8eca7ecb1f9feb1d3ef035ca84158001f36c80c29275c",
  "main.js": "dc99842293976c557b7315e289a40b8ee460e491c954082074bb8b680e4f7bd2",
  "preload-island.js": "d27929dbae63ffafc808d28f7aea03445d6d105136ada9b443efb12caeeb5cd7",
  "main/usage.js": "d73479af3144e56fabec63e81bee83bc76913323b504db4580ff9e484cb8a6f0",
  "renderer/island.html": "678a164777d2a42f67ad2c3334631dbc46eaa676b239ec4abed401a166816ca2",
  "renderer/island.js": "55e643882130cfdffd67bc66d2a7dde3daf212e8afc1a9dc3d20189d3524c38d",
  "renderer/model.mjs": "821d59920ea796cfe5ccd1a3b2d4afed7bd90101e508f3bf882d4fad4f387d7c",
  "renderer/preview.css": "546eeade3c635efcc7c73497e687eeef74bf09109ffe59140da1e4f1a1c98869",
  "tests/adapters-check.js": "1d6cc221874a9cb719572198e6a329d7cdfb83f79d82817cb9302c681ade77de",
  "main/staging-entry.js": "1bf12e9300e3f166c2c250b01e93d5260c4d58c48e14810c9ec5ff0a27caabce"
};
// 从两份第十版成品提取更新的摘要，固定包含 Codex 账户查询的资源。
const daily10 = {
  ...daily9,
  "main/codex-account.js": "f03fef1eecf0ed76e40be497cd2f479f8734cc85f52fe1e86bc07fe6df9294e5",
  "main/codex-transport.js": "b51bd4e5d92e56a0fb595c85471ee88b7855a30476b9b733b09d76c5e0165a4e",
  "main/claude-connection.js": "0f9cff2c6f985146c3abbc878af286c5984054427164879e57e065962f1049c6",
  "main.js": "4c5d3a3164f483aa64265170ff7349f40f9d6ce4e37521c617d0e39bb6b5ed15",
  "preload-island.js": "5f45bc01eb371798386976920e560c4649a3c6bf35f9a6e53c5929ee6a634fb0",
  "main/usage.js": "aa76e2bba4f18d94cc185b1a0d3308b5ecc163f1e8a77d0cc4c8f712db45dd73",
  "renderer/island.html": "c9f69bfca68f0701b4cce0a774e4e2f8d4ddc8ee2c87e9946015f306c27ee13b",
  "renderer/island.js": "417eaf77360f72b72fcca586752070cabce68e03b5d6cc43b2e1345de49b493a",
  "renderer/model.mjs": "8f7dedc7486abe21c10e96c0722c74cdaa7c1acf96d7290d1af4e292af894561",
  "renderer/preview.css": "facd15f00598229a2ddd6287809d29cfb02231660da4bac1676bbdf4dfaacfd1",
  "tests/adapters-check.js": "455caafcc7f18e97252750deb598d3e689be5c01207a2b956bf4731e5d978532",
  "main/staging-entry.js": "a3e8328709b955e0a5cc0ed2e98785ee7001910728b7241640b212d7072f64d0"
};
// 第十一版沿用第十版原生入口。以下为两份成品中发生变化的打包输入。
const daily11 = {
  ...daily10,
  "main/claude-connection.js": "f91634d0840dc4afcbc443359eb18dd68cfb141855f1c734436331d6f73ac42b",
  "main.js": "c6863a4afd7762e8ca38e10b0e7e42cf4af2120a9c01d2fc5a2dcc5208766124",
  "preload-island.js": "126ae24d32c7a0b4a4bef83af80d981402d5f1967981ce7736edd36b5eb84252",
  "renderer/island.html": "49c3b1e2454357d822c2577d43a9eb39de782c1882e5b251d54c7c2ae9e3f58e",
  "renderer/island.js": "a1c705dc841480a696794d22df5e21e054d8190a627b1445614f337cd1e2ab0c",
  "renderer/model.mjs": "0217d2eac0bd9d5862b23e79c067bea84d74dd20ca441851f2cacb224f0595b3",
  "renderer/preview.css": "c9ca7b1356e57b2cb463c9a13b4d2ef9ca71797f499037c9c5b6f2563bc2047e",
  "tests/adapters-check.js": "ceca4f592f8ab82be05eea214b2d2468e2581373988f3453f4dcbf1528a491d1"
};
// 第十二版是最后包含旧状态栏功能的构建。只用旧包的原字节做静态校验。
const daily12 = {
  ...daily11,
  "main/claude-connection.js": "dd881bf9ea8c4dc2dc082074fce3c401a5e9477197615fe0330483b3746644ff",
  "main/account-window.js": "f1ba771d7cefef1525c04e60b0b0f6b90b4ac18fafdd0b4529758da2a5f4e3cd",
  "main.js": "64d3145f82c22793410d0d09e1555405ba96993035a1cbed89060b7dbc443ed7",
  "preload-island.js": "d818d796524962017f11a48f4724b7a16fbdd1d9e654fc52c6b55ee67e37050e",
  "main/clipboard-capture.js": "4823bf24af55984af4dbca7c3ef66ff3b0456743323bd4276d9f61609858c2ce",
  "renderer/island.js": "2baf684eb91bf20e1365c59c6b881a241ae948ec4888cc1f0e1406636300bbb3",
  "renderer/preview.css": "4c8dd0da58f99c8214c7e58b13cd323796917811d3c1b8156a8da0ec0ea62da5",
  "tests/smoke.js": "6865012e9643ca39ef122678df5cefc070f98820ee20062403ff55cfc644c281",
  "tests/adapters-check.js": "007783517538f236f8279699a52b1cb60f2af9b11a314cf46c37a85415e50093"
};
// 第十三版移除了状态栏模块。以下摘要来自最终交付的便携及预发包。
const daily13 = {
  ...daily12,
  "main.js": "7f5015e3c145b4fda39fe617f457126875ee9d6a639a03e5faf4d7b2412de980",
  "preload-island.js": "6918d3979654660b9ad3e203209eeed67e63a06ac43b8b2aa15d3e68a86a1499",
  "main/usage.js": "5beb45b28f78903a8eff0a2776744f9a53dff88e66e6a19bd4f98b4e0b01df65",
  "main/usage-feed.js": "74dd5a6d80574cd86f7d80d85d298f9bbbb11e515035798c8ff13d8dd90be3fe",
  "main/usage-hook.js": "8f8f7feca7d1b152e90e3753c7872604ce752e5022f159668249822d517071f1",
  "main/usage-input.js": "b5512d2529f8a2e09fb05e4938a6132245305e75973c322f19adea23cde34263",
  "renderer/adapter-views.mjs": "6dde2538b8d99512ba0894334326f2a1ee41027d3025c8c2fd8cd53763d4e615",
  "renderer/agent-usage.mjs": "ca9473ac0dad1eabf7fb257027c763b8014f3af169349241d5f4f75ffeafdfd1",
  "renderer/island.html": "fa006abf7f22ae9024b916df767760154e527166a62bfb96976697a556554b22",
  "renderer/island.js": "b4f715f96a48ca7856d10f8c30bb76df1ac0bc595519a0c3ded6d9671d311384",
  "renderer/model.mjs": "e692b1403233d1e48bb264b0a563d2b047ed5813604326ea1eb63463a41576bf",
  "renderer/preview.css": "ec7f0a67228f3f41769b2b9b6bde4a1e2a71ec3e6f75dd2e2cec7a933fe55d3a",
  "tests/smoke.js": "11499fe6e587f63fea7c0e556343cdb851b9a8579b12483eb6584c0364bd820d",
  "tests/window-check.js": "988e043f1f3e883ae338871b8611e83e039eae1293b74cb709ff7dc864b9732d",
  "tests/adapters-check.js": "86d88c4f660a090473a0c6e263e19f0378115912993f6a086cc6b2eba3f3a725"
};
delete daily13['main/claude-share.js'];
delete daily13['main/claude-connection.js'];
// 第十四版沿用原生入口，以下三项为两份成品相对第十三版变更的输入。
const daily14 = {
  ...daily13,
  "main.js": "4c629d02ab3a36453216fb8f6c8437d27fc1ba31bbe398cd91d2090a5f5df807",
  "main/clipboard-capture.js": "dedc528f593ea114260628f06a364354f13b104604584e824a67ee7c65295b6b",
  "tests/window-check.js": "ba5aac312c1b444e5f01afcc5d5247b701870cd48698e31f66c3b264fc5b83af"
};
// 第十五版沿用原生入口，以下摘要取自该版预发和便携成品。
const daily15 = {
  ...daily14,
  "main.js": "3719954430f893f9bd31204424491e5b9896f61b04a329275881f505b4171123",
  "preload-island.js": "3e0c23256bbcd77b84ec9aeb4b834407c165ef652ec7666a97c71699853d291b",
  "main/clip-shortcut.js": "2c076f7436a5bbac3efffd69945c336524341890ac6f445648420ae29faacaa2",
  "main/clipboard-capture.js": "17e809d7bc1c340bb69feacd2e78ed1f4f88e7c99948aae7b3fe87765f838836",
  "renderer/clip-view.mjs": "d791bbbd9ff2d7c20ef29e47c98c8dffc99aad95dc8a45d8485da5a15cdb2e16",
  "renderer/island.html": "0e8c38e7f3837ae2d45e2a2087a4199ba78e2997836f51901953052030aea8f8",
  "renderer/island.js": "0f776e9e77adb1555930c54ec2c15b95cf701be8dd5ee46d0686e619378a85b7",
  "tests/action-fixtures.js": "d1ebc5fc60c6d59d55a08d5db7c8194d39bb34d62eeb8470971e883e8d3501df",
  "tests/smoke.js": "44f540eb444fb7db9ae10de82d5087b4b6c809bafc96592217c8b80272c8f38f",
  "tests/capture-check.js": "af95c68fa925eed22f9bbdbfd8624f4b3cc5c2f2c433616837be40a06a3174aa"
};
// 第十六版沿用原生入口。以下为两份交付包相对第十五版变更的输入摘要。
const daily16 = {
  ...daily15,
  "main/codex-account.js": "59e16185cfa149eb5361d4318c5ae6820b9fc08b3fe9d991a8c86334a060b864",
  "main.js": "1e8bd8346256ba77497d98ca50baa2b8c55d3dc370dd40474686bb95f1db1e05",
  "preload-island.js": "5cbd5f50768eb6e215fc39f8765288e03b022e0ef581bbd462a2f2a882757e29",
  "main/actions.js": "bd7cdc4863e696392835f7486db8b61d776d92459754d127085b39e111a2d394",
  "main/clipboard-capture.js": "f908cd8c0a29310139966cfbfea393377add892a56755b17e6afc305d22bc004",
  "main/layout.js": "19cb55e50856bfb070f01af39c354b511e5345be5903dcb5670352a236fa7abc",
  "main/system-actions.js": "b50c1b981e96d93e674f6876486461d80cd6dab83745352ac55f2f21a6d1a68f",
  "renderer/adapter-views.mjs": "9162b81fb2ec077b9a0e309469ad8577eb16a8cf8446b47029e99f578b8d2299",
  "renderer/clip-view.mjs": "b6d83b62ba3e15cabbfce1b945ef9e38eb90c084f79a3cd26ab4912194fcc908",
  "renderer/island.js": "aa43ac9eaab502f2f55b17dfc28ba53d665993105f84f7a0231cedc91b20fcec",
  "renderer/model.mjs": "3504ac0ff93710e870f0513c02019c01bae01c2364c304db059e059bda3c4059",
  "tests/smoke.js": "9d9480bfbff9b93f049be596249bebf53f51b0be31dd12a5b78115ade77be2ef",
  "tests/capture-check.js": "0bdab5fe880d879cf2ab8f801697c9896aef15fb9d4b1ad4ebff38432c5b88bd"
};
// 第十七版沿用原生入口。以下八项摘要来自便携与预发交付包。
const daily17 = {
  ...daily16,
  "preload-island.js": "7aa76407bb513e15b158e10d47b4b7309feb034be691cd89e42228e661051ef4",
  "main/music-control.js": "5a1bb569678c1008c2bf77da124c3da79d4553dab820fe7791c7db10a7e0df57",
  "main/music-native.js": "b2d8e203d6639446f882e30b9e361ea237913fc2bdbe8965f19959cddec0016a",
  "renderer/adapter-views.mjs": "3d44d258a38c8d6e46e4e7ed90a61184e5d83d345754167d2405b54e2db92773",
  "renderer/clip-view.mjs": "ecc78a2dc15b037342eb58c1e3d72e0c280ac00b5f39199cee5cdc0e6837b1ef",
  "renderer/island.js": "c3c832810295a71625e27d67aa162d03178685d44dc2405515218a210a509ad8",
  "tests/smoke.js": "f6386590ec789dfe23039b1581f4e6fb82179aba19cb5f83ffffb1aad039d393",
  "tests/capture-check.js": "aa7ca53ba11f6235f196319aac18c0847bab0efdefd85cf3f339272e8bdd23d6"
};
// 第十八版原生入口未变。交付包中八项资源相对第十七版更新，便携包含两项自检。
const daily18 = {
  ...daily17,
  "main/codex-transport.js": "e01626a4f8bb4e262bfe7225010262c24598a8c6d5f02206194828090ff80724",
  "main.js": "2480da4a5998dc380ee4e91f5e27d9ca5c46cbdf4fab6fe02e95b69f7f0e229c",
  "preload-island.js": "94ddd78de5c98edae76a66464959cf635f7a1c5f167b22b672fe4d80971a2b83",
  "main/actions.js": "e98acc47a928b37272e58e4b551bc55b8c7f7f176791e81176795db3fd52e6ce",
  "main/clipboard-capture.js": "a29d3e2dafa8fa679f096d56a4990e6244072f0e02d0ee5c63f014bcd64f2f7f",
  "renderer/clip-view.mjs": "c784655367a78dadad3f211b6dd2f4781663aa8c507e2f4e6bc8f464fa444ee6",
  "tests/smoke.js": "6f3a741933249c491dfa197e07beb1307a36d9bf53e6c63e38f488f3da2863b8",
  "tests/capture-check.js": "4168a5569e07c967506878aafa0b849990cb60c8caece3d2f36c48cc8a78eceb"
};
// 第十九版沿用原生入口。六项变更来自交付包，其中适配器自检只随便携包提供。
const daily19 = {
  ...daily18,
  "main.js": "b2fcc8508afc404f8766344a94dc48057266fc318e1f39f1a8fe92b3d5d769f2",
  "preload-island.js": "b126d92bc43eb23b76c5d135e518b6152d08eaa7a4e5a596419fa90461096b5f",
  "main/clip-shortcut.js": "fd3147a1971d0dc61088e8c2440c2aded7ce5645b7144911e418b16fb15bd6a3",
  "main/codex-account.js": "35143986756f41e7c4e44476573eaaa91a7e551d0318d885a58631b14d7f73f4",
  "renderer/island.js": "5ca68fa45a436e5578707a613a816c888066a283c16802ede3baf06ac5de0ffc",
  "tests/adapters-check.js": "b5608e1863e749456e9d03d48ceaeee6b70d4d58318ad7104afd8b266d3c570a"
};
// 第二十版初包。固定四项变动资源，复验包使用单独目录。
const daily20 = {
  ...daily19,
  "main/clip-shortcut.js": "d1788b02a93039079892f6b3feee99b421837639c9eeb8b448f5a2eb3d36fbc7",
  "main/codex-account.js": "6d74f042d66d918d109fd6846b105896106805af5447248161226ea7b225e324",
  "renderer/island.js": "8ab7ff0da8d77ae6c2607a10b9675ba9fea06ff586d8430057fb79f0203002f7",
  "renderer/model.mjs": "1fc7fe46e09dddb1529474d17070d2ba11b0a3c7a7fd26d084a86735e415187d"
};
// 第二十版复验包保留版号，主进程与快捷键处使用单独的资源摘要。
const daily20b = {
  ...daily20,
  "main.js": "76d8f59c5dbb08228fd1e3ba1beaf71cef1eb57df76985025570653c63b7300d",
  "main/clip-shortcut.js": "3acbba11f6baba841c68f35e8dce3dd0f5bed0115cab54c764a48dc7b68a940d"
};
// 第二十一版以第二十版复验包为基础。七项变更从两份归档中核对，自检仅随便携包提供。
const daily21 = {
  ...daily20b,
  "main.js": "a76f4f76bca8422099053a7de88e02739bf081fefd6a0df67e2a0403eb6e0ad6",
  "main/layout.js": "1d4a77f42f23911b59b81d2b5fa454004e78bb9a407bdd41ce42c15584ec8ad6",
  "renderer/island.css": "9d3e405c53439c988f8d2cd988dce1b5c5019e64ba1d9710aca0c75a14121cf5",
  "renderer/island.js": "50b6d0f010e2947551cd4a356ae145bbc500224877726e8adbb99e3b75bd58c5",
  "renderer/model.mjs": "a8bcf5fca8c481cb75702921064fe2dcdbfea56b4da4502e4defff8cef5ef81f",
  "renderer/preview.css": "8322ceeb47e684d353297cd1648e5892a020409f313f5c9492e1609e66a47300",
  "tests/adapters-check.js": "463e17cfa3d5392711d8d4d4f3d7e60fe5e656c636376bad49ee7d8e84cf8d88"
};
// 第二十二版的七项变更来自两份归档，采集自检仅随便携包提供。
const daily22 = {
  ...daily21,
  "main.js": "508c936bccfa828616e51fc9dd4a8a6e4356e8244b7b976a011d2b936e084543",
  "main/codex-account.js": "a8329d84c659a37e38d20b1e80bc4941a797e858c44da6296e411a6b9a27efc1",
  "main/layout.js": "18849c2db28625043884d5a8b8eacc09db1e8a1dcdbe6b980d125bceb944dc90",
  "renderer/island.html": "04d69b99b98bf2dbe62b696fd376e945a13e257534b3d1ab40ff800665424eaf",
  "renderer/island.js": "d1dea8cfb439ed919a08775ff575d3ef1b8f262b57513cdb643aeced52c66239",
  "renderer/preview.css": "e3a4a83186de30db11520dbd58f8999cfb39d7f6c209ac15ced4abf53fc84f90",
  "tests/capture-check.js": "ea5ed04a447b24cbf2f5646fe8d3e112b2fc0e4289be2d62d58397de90903c8b"
};
const fullInputs={8:daily8,9:daily9,10:daily10,11:daily11,12:daily12,13:daily13,14:daily14,15:daily15,16:daily16,17:daily17,18:daily18,19:daily19,20:daily20,21:daily21,22:daily22};
const daily10LauncherSource='853be7cfe6ff20bd4cf918c85906b177f599af809659732b34e3d1d93d1d1418';
const daily9LauncherSource='d36d34565fbc870078b20245834fc05e6a4bca75ccfc6f2cf3397cf593e92de2';
const oldLauncherSource='c9c097ae6bbd3210db0c34e6ed4970638d0325feb427efbab6b6004cda111176';
const daily6UsageSource='94fd4ddefb02d4f775e7a480c1adf3f258cbfcaf73bee34a7895ec3d8b8b3ae8';
const daily13UsageSource='7d14ff129022865042d5c2cb767b45ee0cdb547a691a5083a309123f07dd6746';
// 各行依次固定应用树、ZIP、PNG 修复标志及日用候选版号（早期包为 0）。同版复验包另指定资源清单。
const records = new Map([
  ["staging-arm64-daily22",["3fc75da773a850f9e898378f8a7f2b98b99a6a0a5c2c8957b0a28d2f041b0d41","60c360c786fe61e2c0763e039677058b323410cd3c7d05aabd518b5a56968e63",true,22]],
  ["mac-arm64-daily22",["cd0016eed6f2c5944c36de645181efffcc12753a717d2c0c978b745ee1e579b2","8d99cfe8990650530e359793b4238fcebd959234a7b3e79d405d68be0a4580a3",true,22]],
  ["staging-arm64-daily21",["a4e94e808746929a6d1e2a86ffd195394332a3953b16c18517e89c01b1335af7","097f479a83c374fe258e46d522dbde5e7ab14c6f4df7c57fed1ccd6a8f0598cc",true,21]],
  ["mac-arm64-daily21",["38cde8a21224cdc3b2455f1288c1253579b55cb366202ea438367b4802c23ec4","dd41c2e23cc0455da6ebd57f0c3ae7599654a92dbf448b0bc7ecd1a70c78ebbb",true,21]],
  ["staging-arm64-daily20b",["4cb050c7e1f7f87679a2badeddb1c478a7eed2cfc282faf112e032ae12e1aa7c","87d37d409d6a6e5ce2e89842e3748c6374f9959e4225b532477db2c6198e4a77",true,20,daily20b]],
  ["mac-arm64-daily20b",["3a85df8029445c4eae5c04b9b2acea93fae1d6d19b8cc6e4f57570db5db73d9d","67c485acaf9fbd65b59ecfba5f3c95534a0ac71eec898cd030d7f9437db719ab",true,20,daily20b]],
  ["staging-arm64-daily20",["0ec45145d11e04982367cd9ce47c8e91a3de4fefd00de96000a4da4c45ce7a67","9266ad70c85128651df793ebfebd014e8a938206e94f2893a667a12e69365440",true,20]],
  ["mac-arm64-daily20",["de8242c5b42ec7f3e3389c9bcc6d3791ae700026aaa628ab9e8330d41f4264d9","f5761c3c51a49315249d29b4c864df0bf5d2bc578ce41aa2e03c8c0044986cc1",true,20]],
  ["staging-arm64-daily19",["bf2b3e7523ee27710df69522b037f9341a97e2978bafdb68d818042ec2cc8f7a","4cdaba962750498a99e5ae1793db65bfe406158bbc354d483ac5bb2875d790c5",true,19]],
  ["mac-arm64-daily19",["ebeaa22c2c16415d3f25cbb96744c5e8e4ddb5fd1a2a808ef0e6c60edd4efcc7","6f4e0c50fbca9ab139b6bb050fdef73da9367a963f79f95d966c471718798f2f",true,19]],
  ["staging-arm64-daily18",["02a4ab945c72967bf38879249a62c9709303952abbb02f2af62a637e7f0ec203","3ec6f9f4a681ad1b1ad3bcd91071045fc71033288e92bd54c69ec96b2097bc7c",true,18]],
  ["mac-arm64-daily18",["f2f3db71b873a00549bfa7ea65963a1d32242cd5b7b3f8fa37c33f29c88159e0","b87a5182c5cebc767bd491e1528cc873107295ced2211e9fb85063b486e23992",true,18]],
  ["staging-arm64-daily17",["17aa2778518e4d6787752e4a70fa259a7012a22f27eee8f02cacc9e7a39a155d","bf484a7d8c421867bcd255e5255de128c27654f9fd5a251fd106d2a474f4b702",true,17]],
  ["mac-arm64-daily17",["5295151f8f861559020e22032c303fdddf33e76540a6f6740c0c14f154877c6b","954bc5f478e0adcbfff1d7f2187655a261310790fc90882769b6f2410a2f3c37",true,17]],
  ["staging-arm64-daily16",["d539361004d4fc52d340576e133e10d6f055325217334cc2a328e76d74df7c64","5cba6d4ce41b81a4bbbac98fe148a0440bce6cf016db4770e49b75db6001e5d8",true,16]],
  ["mac-arm64-daily16",["6fa7f0d64c4bee540245164d763a93bd7171f58643d2462ffebfe418c182841f","48d6e5b0c207e3eb09f546a8bc8c5d5c6a5a17d5e9319e1f33d78cc2663ce941",true,16]],
  ["staging-arm64-daily15",["ff2400b6395fc5c76b52ad34dbf12a864d45ae463188b4261c512478c100cadb","46fccd3395024295666ee32c431030f20d75313db26aad8d52dd29266355979a",true,15]],
  ["mac-arm64-daily15",["92a91365461dc16c8cbe574d1877e62926cc6f83db87cce62fa9bc3964af6a8b","bae5d4b732f17ae9e493be20f2bf8822f82d2cb84528d2367d4b20efc70bf7cd",true,15]],
  ["staging-arm64-daily14",["07c9b402dc95827f2b72a53cb2ace9e1db06bb8f214f562444d2ce8b37e39fc8","b020f1f8dfffeb6fb7805df8db4ca341b0ca8fd4ec9bc577eedc24b2bbe9fa19",true,14]],
  ["mac-arm64-daily14",["1f231556d9d32a4ad448257fa5fe23ed37ce9b0853cbd43ea2aed267fff73fb2","479856c6e6d87f01109f3699572282bd6e3521a9a758870b785b6ceba3e7473c",true,14]],
  ["staging-arm64-daily13",["f33cd2736d6d997cfa6e441b3e888efd2a764d211089cd14cd4877eb75761b80","28afa8cb8d5ec77f573b5bcf41dda343119786978cc3a6e7fee6e38c45852358",true,13]],
  ["mac-arm64-daily13",["3fae4073409745068d0ad6efee7a562686ad00fb2afbbc86509a518e9e4107a9","2871623efc35ecb7891e831b4778f38569c982d57c20adde7ae7af466b13e8c3",true,13]],
  ["staging-arm64-daily12",["cbf86a5405e28f057b75e0c01800b670ff2016f21c7748306e2be7f672f1e8c8","3329ef25ac510715507015893c3ea405ed34a5283197cf6294bba7cde6f79ae6",true,12]],
  ["mac-arm64-daily12",["24e1bff8c9993c6b73cfec3a1d7ad83e6f963357e9550cfe72153773437591f0","5cb24570c69bcfba0e92a0415f0d43a2e6eea2eb9b23aedc9e070c2f4e2973bd",true,12]],
  ["staging-arm64-daily11",["cfc428549e67d1c5bc8d11072f60e05024acbe9aeb063100f25cb2290d3dbbea","3463707ac2be4dedc329d0ab1aa4bab235c5cc958247accef76b8121b2b0feb9",true,11]],
  ["mac-arm64-daily11",["e79fab3e96ed734d11aa600df374b11d642a81903d2d8746474a6a5d3541a6a8","b62a0e4343ab4ea1e6eeb067594ca0ac17fb3de6907a2d087b04e8cfd4845a2b",true,11]],
  ["staging-arm64-daily10",["9254f89905899eec6fe7243c9c1cdbd6df9525a6c268837c510fe6e9c57c0d0d","f6698b2c106297a3270479f85b713d01cbd9a95db50493515f1da6b689533eba",true,10]],
  ["mac-arm64-daily10",["cca116aeb1e71f9ca4d83f744945c2c5dcb8b21dfe5ea9b63e881b58ee69ffa6","90cdf239cac5334fa80343c21ac1621dc656758208de866b2603f9573e04bf9d",true,10]],
  ["staging-arm64-daily9",["5ffbe8a22556f262211bb24a95c6be5546e6a261c9d69dbcfd73d5e1282f9ef7","a7a820b4829dee19f3ebdba0a00c6d08641ed42432e2e3f6502071c89efa81d0",true,9]],
  ["mac-arm64-daily9",["de98974d9adbf33c11e00f21d5f3d25a08b61f90f9e7a885fd83b5ed11fc3c15","64f9b36686bdc0775bf022a7891697aec5d02425752f6f0433beddf3edc1e907",true,9]],
  ["staging-arm64-daily8",["7406e605cb8294610f5248113a57a74831dc1466086f1c767d32fb566c2c56db","03b0f4836c95ab08c3fe6cc5c30054d5b3ee51b4a2232ffd64f4a2cf3a79d144",true,8]],
  ["mac-arm64-daily8",["3ea311e8d595008740c4d7688b040856f622893e0433bd41da39cffb2090b597","360072ed4ed614318a6ec22a1019f902b9c216032e5eac86c843c7bc84c3c323",true,8]],
  ["staging-arm64-daily7",["a1f3af8aaa97e897c89167ac126e91004038f7eed7e09b65254674740eb61dce","82575e1b87118897e80fc90a76245465612f50222e64aa704865acc8d5e04a95",true,7]],
  ["mac-arm64-daily7",["3ab6291c9248f09391e9e17035af6ba94b385d1b624e9d747516818a0ad69ab7","2bb1c836543c886478d156b1c56927dd8b107e7670dd5454eed2d1ae6a3f24b3",true,7]],
  ["staging-arm64-daily6",["b09d8db960476ff031664b122a8bfc93ce531954fb5cfc42dc150dc03de0827b","1569ebad13924f48c474cf07ce23992d32e6f7f17a9f77a003fde889d5183aea",true,6]],
  ["mac-arm64-daily6",["e21c139519cdee665e61e57620d900bce4c6182b7f453e97562e07cf0dc48ab2","9efe3f84f570a704b6d03cc68bcde6eabed78294ef2cba418f1670a0b7786cbd",true,6]],
  ["staging-arm64-daily5",["bbe579b7cc9dd138154038b657c30d5b0022fa02d7f9c0dd3c2bf8ccd14c371d","06e6d5ffb5fe0c239c86ba4a7b964bffe3026ff141a4075e34ffcb7a4ee46a99",true,5]],
  ["mac-arm64-daily5",["5236c27ad9b135a6d39d3669a78bb68deee249ad356decd8c09c044070784662","6f929b6e52569cbb0c44a0f35e970160e4fcecfc0aeeb2ef4a68f603bc5d1f91",true,5]],
  ["staging-arm64-daily4",["4be27b41402548c62536820662aa77dfa9bc9dfb41b14c3d3eb989571eed31d3","313938074b9f24ee4ebda80af8cfdaed400b8be5b768ec4685c90ae9ad784732",true,4]],
  ["mac-arm64-daily4",["28e95bc8fe1440cf129ded3e18515d7bb76b6f81b2a6dc23145a2ddeaf91d2ce","0e0bb7950a9bc44ecc0597d8a15d161bbce5d594222755376de85921c4e34653",true,4]],
  ["staging-arm64-daily3",["560d4e552fb6028af3f579e220aaf793ba9da2d9e1f2a731a37448a993d762e1","e9809eef886604c22d5d61ad30b85e904b69c68bc59d8130552438a6c58a57f8",true,3]],
  ["mac-arm64-daily3",["d5f2eacf16df3dbbd78a79d34742d8882cd6961126b689301eefddd06e9d4f50","c85f104ed796c464500e2b536d15c0d9b42038c049584bcf1c547e56144f49ed",true,3]],
  ["staging-arm64-daily2",["143ca0f0c3a94fd987cdb409525c8674bb31e8d7eefcb90ea5de1e99434c7267","5c780ac4bfdfd6f83bf653dd7ef20ddc58aa6b9a95c83321ae9710ca975bab2a",true,2]],
  ["mac-arm64-daily2",["bf0e29fd257e31f974bc7164663fa2f779a22c41b0184d0bbba5f17a75d59403","7277d306e48cbeda82f48856bb333f622b4a739331fafdf7b93e27b638142055",true,2]],
  ["staging-arm64-daily",["4d29ae56c0ad175d1047d6f170014d41e07c75716692a17583a6375587a533d1","fc354d9aee62e90f4a77b033ee8f753285538b089a5db81edf03dec19dccc101",true,1]],
  ["mac-arm64-daily",["d08cdd685a6dcd9c0dbeca2e250f68f0792ffbb32589f9cb7bef0751bd494e46","a4f675f9fec771e5510b52b9c69eecabb6a2d9765e75f83119325cea1b6580f0",true,1]],
  ["mac-arm64",["5debae16c1bbbbd53b1fe7429e700a810077b666e519cb1132001e4dc2944d67","a089975b256aba9dd6ed672ca46d85904cc3187fbaa587ad49b548fdfaa6ac8f",false,0]],
  ["staging-arm64",["628ebcc8c0daa73618fa8695439224a153e72cc2791846b9202d2edbcff6c11d","fefc21bf1a7e15cd41ace5f6c740c3aa0119e4d24efd59826b76a6fb1dc9dbad",false,0]],
  ["staging-arm64-png",["6ad34e196b4eb04ac88bffc06095b6859a8342cd5de5ec9b8665bd84ebc5b68d","92ea5e2d762f9933248485bec61c99b9254888aa98347e0a87a6c7ac3bb11f9a",true,0]],
  ["mac-arm64-png",["dc0c0c3fc4c0b76cabfb7e09a17a6a7d8d30d1df96e67a5bda0daa304e307043","6c03a9c4fa9cca134b431544b4e2c86b2bf3ce2135b9ea6ede91ec28a0d91875",true,0]],
  ["staging-arm64-usage",["32db847e731bd07e874a9050852d8abd68f63b0c9f843d3e8b8115ca67ad4d0b","4a1720db348ac2b5eb68534da1da17eb22fa73480bda006a97e02e65bd4f4d32",false,0]]
]);
function isHistoricalDirectory(dir) {
  return path.dirname(dir)===dist && records.has(path.basename(dir));
}
function previousBuild(dir,tree) {
  if (!isHistoricalDirectory(dir)) return null;
  const record = records.get(path.basename(dir));
  if (record[0]!==tree) return null;
  const [,zip,pngFix,edition,revisionInputs]=record;
  const versions=[beforeDaily,daily,daily2,daily3,daily4,daily5,daily6,daily7];
  const inputs={...(revisionInputs ?? fullInputs[Math.max(8,edition)])};
  for(let i=versions.length-1;i>=edition;i--) Object.assign(inputs,versions[i]);
  if (!pngFix) inputs['renderer/clip-view.mjs']='5280698612539e89bd65ed7ec87cc342e4ccabcfe77be398d7afb6f57d28b1ac';
  const launcherSource=edition>=10 ? daily10LauncherSource : edition===9 ? daily9LauncherSource : oldLauncherSource;
  return {zip,inputs,pngFix,edition,launcherSource,
    daily:edition===1,daily2:edition===2,daily3:edition===3,daily4:edition===4,
    daily5:edition===5,daily6:edition===6,daily7:edition===7,daily8:edition===8,
    daily9:edition===9,daily10:edition===10,daily11:edition===11,daily12:edition===12,
    daily13:edition===13,daily14:edition===14,daily15:edition===15,daily16:edition===16,daily17:edition===17,daily18:edition===18,
    daily19:edition===19,daily20:edition===20 && !revisionInputs,daily20b:revisionInputs===daily20b,
    daily21:edition===21,daily22:edition===22,
    usageSource:edition>=13 ? daily13UsageSource : edition>=6 ? daily6UsageSource :
      edition>=4 ? '747c99abaddc892f54a45cda401732e12175d4d5657cc1815279d01c06e46823' :
      edition===3 ? relayUsageSource : oldUsageSource};
}
module.exports={previousBuild,isHistoricalDirectory};
