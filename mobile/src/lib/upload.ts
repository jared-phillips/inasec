import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
import { Platform } from "react-native";
import { ApiError, post, SITE } from "./api";
import type { DocKind } from "./types";

/* Documents and door photos go straight to private storage with a one-time link. They never pass through our server. */
export interface Picked { uri: string; type: string; size: number }
const MAX = 10 * 1024 * 1024;
const UPLOAD_TIMEOUT = 120000;   // 10 MB on a weak signal

async function sizeOf(uri: string, known?: number | null): Promise<number> {
  if (Platform.OS === "web") return (await (await fetch(uri)).blob()).size;
  return known || new File(uri).size || 0;
}
async function checked(uri: string, type: string, known?: number | null): Promise<Picked> {
  const size = await sizeOf(uri, known);
  if (size > MAX) throw new ApiError("That file is over 10 MB. Try a photo instead.", "too_big");
  if (!size) throw new ApiError("That file couldn't be read. Try another.", "unreadable");
  return { uri, type, size };
}

export async function pickPhoto(from: "camera" | "library"): Promise<Picked | null> {
  if (from === "camera") {
    const p = await ImagePicker.requestCameraPermissionsAsync();
    if (!p.granted) throw new ApiError("Allow the camera for InaSec Pro in your phone's settings, then try again.", "camera_denied");
  }
  // quality below 1 re-encodes to JPEG, so a 12 MB photo from a new phone still fits.
  const o: ImagePicker.ImagePickerOptions = { mediaTypes: ["images"], quality: 0.6, exif: false };
  const r = from === "camera" ? await ImagePicker.launchCameraAsync(o) : await ImagePicker.launchImageLibraryAsync(o);
  const a = r.canceled ? null : r.assets[0];
  return a ? checked(a.uri, a.mimeType || "image/jpeg", a.fileSize) : null;
}
export async function pickFile(): Promise<Picked | null> {
  const r = await DocumentPicker.getDocumentAsync({ type: ["application/pdf", "image/jpeg", "image/png"], copyToCacheDirectory: true });
  const a = r.canceled ? null : r.assets[0];
  return a ? checked(a.uri, a.mimeType || "application/pdf", a.size) : null;
}

async function put(url: string, f: Picked): Promise<void> {
  const failed = () => new ApiError("It didn't upload. Check your signal and try again.", "upload_failed");
  if (Platform.OS === "web") {
    const r = await fetch(url, { method: "PUT", headers: { "Content-Type": f.type }, body: await (await fetch(f.uri)).blob() }).catch(() => { throw failed(); });
    if (!r.ok) throw failed();
    return;
  }
  // "foreground": iOS background uploads (the default) wait for a connection for days instead of failing, so the row would say "Uploading" forever.
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), UPLOAD_TIMEOUT);
  const r = await new File(f.uri).upload(url, { httpMethod: "PUT", headers: { "Content-Type": f.type }, sessionType: "foreground", signal: stop.signal })
    .catch(() => { throw failed(); }).finally(() => clearTimeout(timer));
  if (r.status < 200 || r.status >= 300) throw failed();
}

export async function uploadDocument(kind: DocKind, f: Picked): Promise<void> {
  const r = await post<{ url: string }>(`${SITE}/api/upload-url`, { kind, type: f.type, size: f.size });
  await put(r.url, f);
}
export async function uploadDoorPhoto(jobId: string, f: Picked): Promise<void> {
  const r = await post<{ url: string }>(`tradie/jobs/${jobId}/no-access/photo`, { type: f.type, size: f.size });
  await put(r.url, f);
}
