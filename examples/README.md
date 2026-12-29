# 示例

## 元旦系列复现

[new-year.html](new-year.html) 通过 ID 引用侧栏已加载的 19 个「新年季」模板，不附模板包。保持秀米编辑器打开，确认相应模板在侧栏中；将下方命令的文件名替换为 `new-year.html`。预期 26 个模板顶层组件，另有开头、叠字和结尾，共 29 个。89535 替换编号、正文与图片，其余按原样引用。推荐列表会轮换，缺少模板时中止；不要在正式稿上尝试。复杂模板不支持 `sync`，保留源文件与秀米副本。

## 原生布局与动效展示

[native-showcase.html](native-showcase.html) 是迁移源文件，直接在浏览器打开不会生成秀米组件。配图是仓库自带、代码绘制的四张示例插画（[illus/](illus/)，带「图1–图4」序号标签），不是第三方素材，可放心替换成自己的图。

先用自己的测试稿 ID 替换 `YOUR_TEST_ID`。第一条把插画传进自己的图库（占 4 个名额，映射写进 `image-map.json`，重跑不重复传）；第二条只预检，预期 24 个顶层组件、两段内嵌动画、一个 `svg-fade` 和一个 `overlay`（背景图上放两段独立文字）；**第三条会覆盖该测试稿正文**，请先备份并确认目标。

```bash
node scripts/xiumi.cjs upload --dir examples/illus --map image-map.json
node scripts/xiumi.cjs migrate --paper YOUR_TEST_ID --html examples/native-showcase.html --native --map image-map.json --only-html
node scripts/xiumi.cjs migrate --paper YOUR_TEST_ID --html examples/native-showcase.html --native --map image-map.json
node scripts/xiumi-layout.cjs listpreview --paper YOUR_TEST_ID --width 375 --out lp-demo.png
```

在编辑器里试换一张图、双击改图注，保存重开核对其余格子。在「我的图文」预览里观察呼吸文字与蓝点，点击最后的封面，看图 2、3、4 是否展开。微信端需另测。

## 普通 HTML 战报

`sample-post.html` 是一份**虚构**的社团战报，结构与配色跟真实排版一致，人名全部是「张同学」「李同学」这类占位符，配图是 `make-placeholders.py` 生成的纯色渐变图。可以直接拿来试跑整条链路。

## 试跑

```bash
node scripts/xiumi.cjs status
node scripts/xiumi.cjs new
node scripts/xiumi.cjs migrate --paper <id> --html examples/sample-post.html --map examples/image-map.json
node scripts/xiumi-layout.cjs listpreview --paper <id> --check-file examples/check.txt --out lp.png
```

`image-map.json` 第一次不存在也没关系，`migrate` 会把上传后的图床 URL 写进去（默认写到 `--map` 指定的路径）。四张图会占掉图库四个名额。

## 换成自己的内容

- 文案、比分、名单直接改 HTML；
- 配图替换 `images/` 下的同名文件，或改 `<img src>`；
- 竖版长图、横版合影混排时注意宽度合计小于 100%，细则见 `docs/版式规范.md`。

`make-placeholders.py` 只是生成占位图用的，可以删掉。
