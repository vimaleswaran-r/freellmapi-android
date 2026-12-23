-keepattributes *Annotation*
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-keepclassmembers class co.freellmapi.app.MainActivity$FreeApiAndroidInterface {
    *;
}
-keep class co.freellmapi.app.BuildConfig { *; }
