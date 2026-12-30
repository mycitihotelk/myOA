import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webSrc = path.join(root, "web", "src");
const require = createRequire(path.join(root, "web", "package.json"));
const esbuild = require("esbuild");

let pass = 0;
let fail = 0;
const failures = [];
function check(name, ok, detail = "") {
  if (ok) pass++;
  else {
    fail++;
    failures.push(name + (detail ? " :: " + detail : ""));
  }
  console.log((ok ? "PASS" : "FAIL") + " " + name + (detail && !ok ? " :: " + detail : ""));
}

function read(rel) {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

const rooms = read("web/src/screens/RoomsAndInspection.tsx");
const duties = read("web/src/screens/ShiftAndDuties.tsx");
const extra = read("web/src/screens/ExtraBedsScreen.tsx");
const pci = read("web/src/screens/PciAndFo.tsx");
const ops = read("web/src/screens/OpsAndSettings.tsx");
const leave = read("web/src/screens/LeaveModuleScreen.tsx");
const app = read("web/src/App.tsx");
const helper = read("web/src/photoCapture.ts");
const button = read("web/src/components/PhotoCaptureButton.tsx");
const modal = read("web/src/components/CameraCaptureModal.tsx");
const setup = read("web/src/components/CameraSetupBanner.tsx");
const styles = read("web/src/styles.ts");
const opsUpload = read("server/src/operations.ts");

check("shared helper exists", helper.includes("export async function capturePhotoFile"));
check("helper validates image files", helper.includes("export function isImageFile") && helper.includes("image/"));
check("helper compresses to 1280 JPEG 0.78", helper.includes("PHOTO_MAX_DIMENSION = 1280") && helper.includes("PHOTO_JPEG_QUALITY = 0.78") && helper.includes("image/jpeg"));
check("helper uploads in live mode", helper.includes("isLiveServerMode()") && helper.includes("apiUploadAttachment"));
check("helper guards concurrent slot uploads", helper.includes("inflight"));
check("shared camera button opens live camera modal", button.includes("CameraCaptureModal") && button.includes('type="button"'));
check("shared camera button ignores empty cancel", button.includes("Photo capture cancelled"));
check("live camera modal requests rear camera", modal.includes("navigator.mediaDevices.getUserMedia") && modal.includes('facingMode: { ideal: "environment" }') && modal.includes("{ video: true, audio: false }"));
check("live camera modal shows Capture Photo and phone camera fallback", modal.includes('tx("Capture Photo")') && modal.includes('tx("Use Phone Camera App")') && modal.includes('type="file"') && modal.includes('accept="image/*"') && modal.includes('capture="environment"'));
check("live camera modal uses native label file controls", modal.includes('htmlFor={cameraInputId}') && modal.includes('className="sr-file-input"') && !modal.includes("input.click()") && !modal.includes("fileRef"));
check("live camera modal keeps only the environment camera fallback input", modal.includes('capture="environment"') && modal.includes('data-testid="camera-fallback-input"') && (modal.match(/accept="image\/\*"/g) || []).length === 1);
check("live camera modal never offers gallery photo picking", !modal.includes('tx("Choose / Take Photo")') && !modal.includes('data-testid="camera-picker-input"') && !modal.includes("pickerInputId") && !modal.includes("choose or take photo"));
check("live camera modal shows Capture Photo only while live", modal.includes("{live ? (") && modal.includes('tx("Capture Photo")'));
check("live camera modal hides phone camera fallback unless start failed", modal.includes("{showRetry ? (") && modal.includes('tx("Use Phone Camera App")') && modal.includes('tx("Allow / Retry Camera")'));
check("live camera modal resets file inputs after read", modal.includes('e.target.value = ""') && modal.includes("e.target.files?.[0]"));
check("live camera modal shows Allow / Retry Camera on error", modal.includes('tx("Allow / Retry Camera")') && modal.includes("void startCamera()") && modal.includes("showRetry"));
check("live camera modal reports real camera error codes", modal.includes("NotAllowedError") && modal.includes("PermissionDeniedError") && modal.includes("NotFoundError") && modal.includes("cameraErrorMessage"));
check("live camera modal stops tracks on cleanup", modal.includes("getTracks().forEach") && modal.includes("track.stop()"));
check("live camera modal compresses through capturePhotoFile", modal.includes("capturePhotoFile") && modal.includes("PHOTO_MAX_DIMENSION") && modal.includes("PHOTO_JPEG_QUALITY"));
check("sr-file-input CSS is visually hidden without display none or font-size 0", styles.includes(".sr-file-input { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }") && !/\.sr-file-input[^{]*\{[^}]*display:\s*none/.test(styles) && !/\.sr-file-input[^{]*\{[^}]*font-size:\s*0/.test(styles));
check("fallback file input is not nested in a stopPropagation label", !modal.includes("stopPropagation") && modal.includes('className="sr-file-input"') && !modal.includes("display: none") && !modal.includes("font-size: 0"));
check("tilecam overlay is transparent so guide photos stay visible", styles.includes(".phototile .tilecam {") && styles.includes("background: transparent; border: 0; padding: 0; margin: 0; appearance: none; -webkit-appearance: none; outline: none;"));
check("install and home camera setup prompt requests permission", app.includes("CameraSetupBanner") && setup.includes('tx("Enable Camera")') && setup.includes("navigator.mediaDevices.getUserMedia") && setup.includes('facingMode: { ideal: "environment" }') && setup.includes("navigator.permissions?.query") && setup.includes('name: "camera" as PermissionName') && setup.includes("myoa_camera_setup_done") && setup.includes("getTracks().forEach"));

check("rooms open CameraCaptureModal for photo tiles", rooms.includes("CameraCaptureModal") && rooms.includes("openShotCamera"));
check("rooms camera controls are buttons, not file labels", rooms.includes('type="button"') && rooms.includes('className="cam"') && !rooms.includes('className="camfile"') && !rooms.includes("<label className=\"cam\""));
check("rooms untaken tiles open camera from the image as well as the camera button", rooms.includes('className="tilecam"') && rooms.includes('className="cam"'));
check("rooms camera tap clears STAND SHOW overlay", rooms.includes("setShotInfo(\"\")") && rooms.includes("openShotCamera(sh.id, false)"));
check("standshow overlay dismisses on tap", rooms.includes('className="standshow"') && rooms.includes('role="button"') && rooms.includes("setShotInfo(\"\")"));
check("camera button stacks above standshow", styles.includes(".phototile .cam {") && styles.includes("z-index: 4; overflow: hidden;") && styles.includes(".phototile .standshow {") && styles.includes("z-index: 3;"));
check("taken photo opens retake cancel popup", rooms.includes('role="dialog"') && rooms.includes("setRetakeId(sh.id)") && rooms.includes('tx("Retake")') && rooms.includes('tx("Cancel")'));
check("retake popup opens live camera modal", rooms.includes("openShotCamera(sh.id, true)") && rooms.includes('tx("Retake")'));
check("retake cancel keeps the taken photo", rooms.includes('onClick={() => { setRetakeId(""); }}') && rooms.includes('tx("Cancel")'));
check("retake cancel labels exist for translation", rooms.includes('tx("Retake")') && rooms.includes('tx("Cancel")'));
check("info hit box is smaller than the camera button", styles.includes(".phototile .info { flex: none; width: 32px; height: 32px;"));
check("failed room photo upload toasts and clears jammed overlay state", rooms.includes("Room shot not marked taken: capture failed") && rooms.includes("onToast(message)") && rooms.includes("setRetakeId(\"\")"));
check("rooms render captured photo instead of guide once taken", rooms.includes("taken ? shot.dataUrl : GUIDE_IMG[sh.id]"));
check("rooms do not mark a shot from a one-tap timestamp", !/setShots\(\(p\) => \(\{ \.\.\.p, \[r\.id\]: \{ \.\.\.\(p\[r\.id\] \|\| \{\}\), \[id\]: nowTime\(\) \} \}\)\)/.test(rooms));
check("rooms skip cancelled or empty capture", rooms.includes("camera picker cancelled"));
check("rooms reject capture helper failures without marking taken", rooms.includes("CameraCaptureModal") && rooms.includes("Room shot not marked taken"));
check("rooms Quick Demo hidden in live mode", rooms.includes("nTaken < 8 && !isLiveServerMode()") && rooms.includes("Take all 8 (Quick Demo)"));
check("rooms live mode does not autofill before shots", rooms.includes("Before-shot autofill skipped: live production mode"));
check("rooms stain capture requires a real photo file", rooms.includes("Capture Stain Photo") && rooms.includes("PhotoCaptureButton") && !rooms.includes("shots: c.shots + 1"));
check("rooms fixture photo uses shared camera capture", rooms.includes('kind="FIXTURE"') && rooms.includes("photoUrl: photo.dataUrl"));
check("HK attendants do not see Guest line", rooms.includes("hideGuestForHkAttendant") && rooms.includes('staff.dept === "Housekeeping"') && rooms.includes('staff.role === "attendant"') && rooms.includes('staff.role === "night_hk"') && rooms.includes("!hideGuestInfo && r.guestName") && (rooms.match(/!hideGuestInfo && r\.guestName/g) || []).length >= 3);
check("supervisors managers FO still can see Guest line", rooms.includes('tx("Guest:")') && rooms.includes("hideGuestInfo") && !rooms.includes('staff.role === "supervisor" && hideGuestInfo') && rooms.includes('staff.role === "supervisor" || staff.role === "hod" || staff.role === "admin" || staff.role === "hm"'));

const audited = [
  ["ShiftAndDuties before/after", duties, "DUTY_BEFORE", "DUTY_AFTER"],
  ["Extra beds setup", extra, "EXTRA_BED"],
  ["PCI damage", pci, "PCI_DAMAGE"],
  ["Fixture replacement", ops, "FIXTURE_DAMAGED", "FIXTURE_REPLACEMENT"],
  ["Maintenance close/PM/rounds", ops, "MAINT_CLOSE", "PM_PROOF", "MAINT_ROUNDS"],
  ["Lost and Found", ops, "LOST_FOUND", "LOST_FOUND_HANDOVER"],
  ["Leave MC proof", leave, "leave_mc"],
];
for (const [name, src, ...kinds] of audited) {
  check(name + " uses PhotoCaptureButton", src.includes("PhotoCaptureButton"));
  for (const kind of kinds) check(name + " kind " + kind, src.includes(kind));
}

check("duties no longer mark before photo from a boolean tap", !duties.includes("beforePhoto: true }));"));
check("PCI no longer marks damage photo from a boolean tap", !pci.includes("onClick={() => setPhoto(true)}"));
check("extra beds no longer mark setup photo from a boolean tap", !extra.includes("setSetupPhotos((p) => ({ ...p, [r.id]: true }))"));
check("lost and found handover fake capture button removed", !ops.includes('setHandoverPhotoName("handover-" + Date.now() + ".jpg")'));
check("leave MC no longer fakes a proof filename on tap", !leave.includes('setMcUploaded(leaveType.replace(/[^A-Z]/gi, "") + "-" + from + ".jpg")}') || leave.includes("onCaptured"));
check("leave live upload uses captured image bytes", leave.includes("dataUrlToBase64") && !leave.includes('btoa("MC-PROOF:"'));
check("block photo input uses environment camera capture", ops.includes('data-testid="block-photo-input"') && ops.includes("CameraCaptureModal") && modal.includes('capture="environment"'));

check("Quick Demo gated off in live rooms UI", /nTaken < 8 && !isLiveServerMode\(\)/.test(rooms));
check("Live Day Movement Simulation gated off in live mode", app.includes("Live Day Movement Simulation skipped: live production mode") && app.includes("if (isLiveServerMode())"));
check("preview sim controls remain behind non-live drawer", app.includes("{!liveMode && drawerOpen && (") && app.includes("Run Live Day Sim"));

check("server attachment limit remains 5 MB", opsUpload.includes("MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024"));

const bundle = path.join(root, "tests", ".photo-capture-bundle.mjs");
await esbuild.build({
  entryPoints: [path.join(webSrc, "photoCapture.ts")],
  bundle: true,
  format: "esm",
  outfile: bundle,
  logLevel: "error",
  platform: "neutral",
  external: [],
});
const mod = await import(pathToFileURL(bundle).href + "?t=" + Date.now());
fs.rmSync(bundle, { force: true });

check("isImageFile accepts jpeg", mod.isImageFile({ type: "image/jpeg", name: "room.jpg" }));
check("isImageFile accepts png by extension", mod.isImageFile({ type: "", name: "stain.PNG" }));
check("isImageFile rejects pdf", !mod.isImageFile({ type: "application/pdf", name: "mc.pdf" }));
check("isImageFile rejects empty", !mod.isImageFile(null));

const cancelled = await mod.capturePhotoFile(null, { slot: "room-cancel", kind: "ROOM_BEFORE" });
check("cancel returns null and does not invent a photo", cancelled === null);

let nonImageThrew = false;
try {
  await mod.capturePhotoFile({ type: "application/pdf", name: "notes.pdf" }, { slot: "room-pdf", kind: "ROOM_BEFORE" });
} catch (err) {
  nonImageThrew = /photo image/i.test(String(err && err.message));
}
check("non-image file throws and does not mark taken", nonImageThrew);

console.log("TOTAL", pass + fail, "PASS", pass, "FAIL", fail);
if (fail) {
  console.log(failures.join("\n"));
  process.exitCode = 1;
}
