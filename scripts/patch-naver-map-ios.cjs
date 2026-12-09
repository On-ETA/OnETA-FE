const fs = require('node:fs');
const path = require('node:path');

const podspec = 'mj-studio-react-native-naver-map.podspec';
const dependency = '  s.dependency "NMapsMap", "3.23.2"';
const geometry = '  s.frameworks = "NMapsGeometry"';

function patchPodspec(source) {
  if (source.includes(geometry)) return source;
  if (source.split(dependency).length !== 2) {
    throw new Error('Review the Naver map podspec before applying the iOS geometry linkage');
  }

  // The pod references geometry classes directly when linked as a dynamic framework.
  return source.replace(dependency, `${dependency}\n${geometry}`);
}

if (require.main === module) {
  const file = path.resolve(__dirname, '../node_modules/@mj-studio/react-native-naver-map', podspec);
  const source = fs.readFileSync(file, 'utf8');
  const patched = patchPodspec(source);
  if (patched !== source) fs.writeFileSync(file, patched);
}

module.exports = { patchPodspec };
