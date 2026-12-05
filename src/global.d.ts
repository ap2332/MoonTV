/* eslint-disable */

// 全域性型別宣告
// 允許以副作用方式匯入 .css 檔案（例如佈局中的 globals.css 以及
// sweetalert2 等第三方樣式），避免 TypeScript 報 ts(2882)
// “找不到模組或其對應的型別宣告”。
declare module '*.css';
declare module '*.css?*';
