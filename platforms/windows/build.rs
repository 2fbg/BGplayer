// The .exe's icon and version details (shown in Explorer, the taskbar and the window).
fn main() {
    println!("cargo:rerun-if-changed=assets/icon.ico");
    // the shared app is built into the .exe: rebuild when it changes
    println!("cargo:rerun-if-changed=../../app");
    let mut res = winresource::WindowsResource::new();
    res.set_icon_with_id("assets/icon.ico", "1");
    res.set("ProductName", "Mdluex IPTV");
    res.set("FileDescription", "Mdluex IPTV");
    res.set("CompanyName", "Mdluex Industries");
    res.set("LegalCopyright", "Mdluex Industries");
    res.compile().expect("Windows resources");
}
