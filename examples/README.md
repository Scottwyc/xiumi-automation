# 示例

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
