package com.eqassistant.app;

import android.content.Context;
import android.media.AudioDeviceCallback;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.os.Build;

import java.util.Locale;

/**
 * Monitors Android AudioManager output devices (BT -> USB -> Wired -> Speaker)
 * and safely handles AudioDeviceCallback registration/unregistration lifecycle.
 */
final class AudioDeviceMonitor {
    private final MainActivity host;
    private AudioDeviceCallback callback;

    AudioDeviceMonitor(MainActivity host) {
        this.host = host;
    }

    void register() {
        if (callback != null) return;
        try {
            AudioManager am = (AudioManager) host.getSystemService(Context.AUDIO_SERVICE);
            if (am != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                callback = new AudioDeviceCallback() {
                    @Override
                    public void onAudioDevicesAdded(AudioDeviceInfo[] addedDevices) {
                        notifyWeb();
                    }

                    @Override
                    public void onAudioDevicesRemoved(AudioDeviceInfo[] removedDevices) {
                        notifyWeb();
                    }
                };
                am.registerAudioDeviceCallback(callback, null);
            }
        } catch (Exception ignored) {}
    }

    void unregister() {
        if (callback == null) return;
        try {
            AudioManager am = (AudioManager) host.getSystemService(Context.AUDIO_SERVICE);
            if (am != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                am.unregisterAudioDeviceCallback(callback);
            }
        } catch (Exception ignored) {
        } finally {
            callback = null;
        }
    }

    void notifyWeb() {
        host.evalJs("if(window.onNativeAudioDeviceChanged){window.onNativeAudioDeviceChanged();}");
    }

    String detectAudioOutputDeviceJson() {
        String kind = "speaker";
        String name = "手機揚聲器";
        boolean isSpeaker = true;
        try {
            AudioManager am = (AudioManager) host.getSystemService(Context.AUDIO_SERVICE);
            if (am != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                AudioDeviceInfo[] devs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS);
                AudioDeviceInfo bt = null;
                AudioDeviceInfo usb = null;
                AudioDeviceInfo wired = null;
                for (AudioDeviceInfo d : devs) {
                    int t = d.getType();
                    if (t == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP
                            || (Build.VERSION.SDK_INT >= 31 && (t == AudioDeviceInfo.TYPE_BLE_HEADSET || t == AudioDeviceInfo.TYPE_BLE_SPEAKER))
                            || t == AudioDeviceInfo.TYPE_HEARING_AID) {
                        if (bt == null) bt = d;
                    } else if (t == AudioDeviceInfo.TYPE_USB_HEADSET || t == AudioDeviceInfo.TYPE_USB_DEVICE) {
                        if (usb == null) usb = d;
                    } else if (t == AudioDeviceInfo.TYPE_WIRED_HEADSET || t == AudioDeviceInfo.TYPE_WIRED_HEADPHONES) {
                        if (wired == null) wired = d;
                    }
                }
                AudioDeviceInfo chosen = bt != null ? bt : (usb != null ? usb : wired);
                if (chosen != null) {
                    isSpeaker = false;
                    CharSequence pn = chosen.getProductName();
                    String rawName = pn != null ? pn.toString().trim() : "";
                    if (chosen == bt) {
                        kind = "bt";
                        name = (!rawName.isEmpty() && !rawName.equalsIgnoreCase("Android")) ? rawName : "藍牙耳機";
                    } else if (chosen == usb) {
                        kind = "usb";
                        name = (!rawName.isEmpty() && !rawName.equalsIgnoreCase("Android")) ? rawName : "USB-C 耳機";
                    } else {
                        kind = "wired";
                        name = "有線耳機";
                    }
                }
            }
        } catch (Exception ignored) {}

        String cleanName = name.replaceAll("[\\x00-\\x1F\\x7F]+", " ").trim();
        if (cleanName.isEmpty()) cleanName = isSpeaker ? "手機揚聲器" : "已連線耳機";
        String safeName = MainActivity.jsonEscape(cleanName);
        String slug = cleanName.toLowerCase(Locale.US).replaceAll("[^a-z0-9\u4e00-\u9fff_-]+", "_").replaceAll("^_+|_+$", "");
        if (slug.isEmpty()) slug = "default";
        String keyBase = kind + ":" + slug;
        return "{\"kind\":\"" + kind + "\",\"name\":\"" + safeName + "\",\"isSpeaker\":" + (isSpeaker ? "true" : "false") + ",\"key\":\"" + keyBase + "\"}";
    }
}
