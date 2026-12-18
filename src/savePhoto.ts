// Een gemaakte foto in de galerij van de telefoon zetten (map Pictures), zodat hij niet weg is als de AI-herkenning mislukt.
// Vanaf Android 11 mag een app een eigen foto toevoegen zonder toestemming te vragen; oudere versies vragen er één keer om.
// De app kan je andere foto's niet bekijken (zie `blockedPermissions` in app.config.js).

import { Platform } from 'react-native';

export async function savePhotoToGallery(uri: string): Promise<void> {
  // Pas laden als het nodig is: een probleem met dit onderdeel mag de app nooit tegenhouden bij het opstarten.
  const ML = require('expo-media-library') as typeof import('expo-media-library');
  if (Platform.OS !== 'android' || Number(Platform.Version) < 30) {
    const p = await ML.requestPermissionsAsync(true, ['photo']);
    if (!p.granted) throw new Error('De app mag geen foto’s bewaren. Zet dat aan bij de app-instellingen van Android.');
  }
  await ML.Asset.create(uri);
}
