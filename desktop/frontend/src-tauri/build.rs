fn main() {
    tauri_build::build()

    // tauri_build embeds the Windows resource (RT_ICON/RT_GROUP_ICON) from
    // bundle.icon into resource.lib, but it does NOT declare the icon files
    // as build-script inputs. Cargo then keeps a stale resource.lib forever:
    // swapping icons/icon.ico and rebuilding silently produced an .exe (and
    // tray icon) with the OLD artwork. Declare the inputs explicitly so an
    // icon change always re-runs this script and re-embeds the new icons.
    ;
    println!("cargo:rerun-if-changed=icons");
    println!("cargo:rerun-if-changed=tauri.conf.json");
}
