import { buildViewer } from './standalone-view.mjs';
await buildViewer({
  entry: 'KeyOnDesk.tsx',
  name: 'WraithKeyOn',
  title: 'Key-on review',
  output: 'artifacts/diagnostics/WRAITH-Key-On-Review.html',
});
