package com.kassawmar.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.RingtoneManager;

import com.google.androidbrowserhelper.trusted.DelegationService;

/**
 * Chrome passes every notification of the site to this service, and the app shows it.
 * A notification that says someone is calling is shown as a real call: the phone's own ringtone,
 * repeating until answered or declined, with a full-screen call screen when the phone is locked.
 * Every other notification (a new message) is shown the usual way.
 */
public class CallService extends DelegationService {
    static final String CHANNEL = "incoming_calls_v1";
    static final String CALL_WORD = "מתקשר";          // the web app's call notifications are titled "… מתקשר אליך"
    static final long RING_FOR_MS = 35000;            // stop by itself if nothing renews the notification

    @Override
    public boolean onNotifyNotificationWithChannel(String platformTag, int platformId, Notification notification, String channelName) {
        try {
            CharSequence title = notification.extras == null ? null : notification.extras.getCharSequence(Notification.EXTRA_TITLE);
            if (title != null && title.toString().contains(CALL_WORD)) return ring(platformTag, platformId, notification, title.toString());
        } catch (Throwable e) {
            // anything unexpected: fall back to an ordinary notification
        }
        return super.onNotifyNotificationWithChannel(platformTag, platformId, notification, channelName);
    }

    private boolean ring(String tag, int id, Notification original, String title) {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm == null || !nm.areNotificationsEnabled()) return false;
        if (nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, getString(R.string.calls_channel), NotificationManager.IMPORTANCE_HIGH);
            ch.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE), new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
            ch.enableVibration(true);
            ch.setVibrationPattern(new long[]{0, 800, 400, 800, 400, 800});
            ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            nm.createNotificationChannel(ch);
        }
        Intent screen = new Intent(this, IncomingCallActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_NO_USER_ACTION)
                .putExtra(IncomingCallActivity.TITLE, title)
                .putExtra(IncomingCallActivity.TAG, tag)
                .putExtra(IncomingCallActivity.ID, id)
                .putExtra(IncomingCallActivity.CONTENT, original.contentIntent)
                .putExtra(IncomingCallActivity.DELETE, original.deleteIntent);
        PendingIntent fullScreen = PendingIntent.getActivity(this, 1, screen, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Notification.Builder b = Notification.Builder.recoverBuilder(this, original);
        b.setChannelId(CHANNEL)
                .setSmallIcon(R.drawable.ic_notification_icon)
                .setCategory(Notification.CATEGORY_CALL)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .setOnlyAlertOnce(false)
                .setFullScreenIntent(fullScreen, true)
                .setTimeoutAfter(RING_FOR_MS);
        Notification n = b.build();
        n.flags |= Notification.FLAG_INSISTENT;          // keep ringing until it is opened or cancelled
        nm.notify(tag, id, n);
        return true;
    }

    @Override
    public void onCancelNotification(String platformTag, int platformId) {
        super.onCancelNotification(platformTag, platformId);
        IncomingCallActivity.closeIfShowing(platformTag, platformId);     // the caller hung up
    }
}
