# 画板书写资源

流江毛笔草体与马善政楷体保留原字体的字形和映射，以 WOFF2 随画板分发。两款字体均按 SIL Open Font License 1.1 授权。对应的 OFL 文件保留原作者和许可全文。[流江毛笔草体](https://github.com/google/fonts/tree/main/ofl/liujianmaocao) · [马善政楷体](https://github.com/google/fonts/tree/main/ofl/mashanzheng)

`medians.json.gz` 取自 Hanzi Writer Data 2.0.1 的笔画中线，按原笔顺保留每笔的点，将坐标归一化至单字笔路包围盒的 0–100，纵轴向下，点以 x、y 交替存储。原始数据来自 Make Me a Hanzi 及文鼎字体，沿用随附的 Arphic Public License。[Hanzi Writer Data](https://github.com/chanind/hanzi-writer-data) · [Make Me a Hanzi](https://github.com/skishore/makemeahanzi)

`pen-paths.json` 中的路径根据所选字体的实际字形编排，坐标相对于单字墨迹包围盒。按字体、汉字查找，优先于通用笔路。草体收录《峨眉山月歌》的题名、诗句及落款，楷体另校准了「峨眉」。未收录通用或专用笔路的字符按字显现。
