import { buildViewer } from './standalone-view.mjs';
await buildViewer({
  entry: 'FieldDesk.tsx',
  name: 'WraithField',
  title: 'Diagnostic review',
  output: 'artifacts/WRAITH-Diagnostics.html',
  packaged: true,
});
