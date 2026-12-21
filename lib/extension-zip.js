// Fabrique le ZIP de l'extension, réglée pour ce site et aucun autre.
import { readdir, readFile } from 'node:fs/promises';
import { crc32 } from 'node:zlib';
import { join } from 'node:path';

export async function extensionZip(dir, siteUrl) {
  const site = new URL(siteUrl);
  const files = [];
  for (const name of (await readdir(dir)).sort()) {
    let data = await readFile(join(dir, name));
    if (name === 'manifest.json') {
      const manifest = JSON.parse(data);
      manifest.content_scripts[0].matches = [`${site.protocol}//${site.hostname}/*`];
      data = Buffer.from(JSON.stringify(manifest, null, 2));
    }
    // À la racine : Windows et Mac créent déjà un dossier en décompressant. Un
    // dossier de plus, et Chrome ne trouve pas le manifeste dans celui choisi.
    files.push({ name: Buffer.from(name), data });
  }
  return zip(files);
}

// Archive sans compression : le format minimal, suffisant pour quatre petits fichiers.
function zip(files) {
  const DATE = 0x5c21; // date fixe, pour un fichier toujours identique
  const parts = [];
  const directory = [];
  let offset = 0;
  for (const { name, data } of files) {
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(0x0800, 2); // noms en UTF-8
    common.writeUInt16LE(DATE, 8);
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(data.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(name.length, 22);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10); // position du fichier dans l'archive
    parts.push(Buffer.from('PK\x03\x04', 'latin1'), common, name, data);
    directory.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), common, tail, name);
    offset += 30 + name.length + data.length;
  }
  const index = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1');
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, index, end]);
}
