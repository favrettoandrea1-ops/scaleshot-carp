import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

const isSingle = process.env.SINGLE_FILE === 'true';

export default defineConfig({
  base: './',
  plugins: isSingle ? [viteSingleFile()] : [],
  build: {
    target: 'es2020',
    // Inline the 3 small (~100KB) demo photos so ScaleID works 100% offline with zero extra requests
    assetsInlineLimit: isSingle ? 100000000 : 262144,
    cssCodeSplit: !isSingle,
  },
});
