import { buildTool } from '../../scripts/build-tool.mjs';

export function build() {
  return buildTool(new URL('.', import.meta.url), 'Word Counter');
}
