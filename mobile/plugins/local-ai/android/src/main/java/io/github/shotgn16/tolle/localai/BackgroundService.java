package io.github.shotgn16.tolle.localai;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;

/**
 * The "Tolle is working" notification. While it shows, Android keeps Tolle running with the screen off or another app
 * open. It goes when the work is done, when you swipe Tolle away, or after Android's daily limit (about six hours).
 */
public class BackgroundService extends Service {

    private static final int ID = 7100;
    private static final String CHANNEL = "tolle_work";
    private static volatile BackgroundService running;
    private PowerManager.WakeLock awake;

    static boolean active() {
        return running != null;
    }

    static void end(Context c) {
        running = null;                       // at once, so that nothing talks to a service on its way out
        c.stopService(new Intent(c, BackgroundService.class));
    }

    /**
     * Change the words of the notification. False when it isn't showing, so it has to be started first.
     * Starting the service again would do the same, but Android refuses that ten seconds after you leave Tolle.
     */
    static boolean say(String text) {
        BackgroundService s = running;
        if (s == null) return false;
        s.getSystemService(NotificationManager.class).notify(ID, s.notification(text));
        return true;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String text = intent == null ? "" : intent.getStringExtra("text");
        try {
            int type = Build.VERSION.SDK_INT >= 29 ? ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC : 0;
            ServiceCompat.startForeground(this, ID, notification(text), type);
        } catch (RuntimeException e) {          // not allowed right now, or today's limit is used up
            stopSelf();
            return START_NOT_STICKY;
        }
        running = this;
        if (awake == null) {
            awake = ((PowerManager) getSystemService(Context.POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "tolle:work");
            awake.setReferenceCounted(false);
            awake.acquire(6 * 60 * 60 * 1000L);
        }
        return START_NOT_STICKY;
    }

    private Notification notification(String text) {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel c = new NotificationChannel(CHANNEL, "Work in progress", NotificationManager.IMPORTANCE_LOW);
            c.setDescription("Shown while Tolle downloads or writes in the background");
            c.setShowBadge(false);
            getSystemService(NotificationManager.class).createNotificationChannel(c);
        }
        Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
        PendingIntent tap = open == null ? null : PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_tolle)
            .setContentTitle("Tolle is working")
            .setContentText(text)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(text))
            .setContentIntent(tap)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)     // Android 12+ would wait ten seconds
            .build();
    }

    /** Swiping Tolle away in the list of recent apps stops everything. */
    @Override
    public void onTaskRemoved(Intent root) {
        stopSelf();
    }

    /** Android 15 and later: the daily limit is reached. The service has to stop within seconds. */
    @Override
    public void onTimeout(int startId, int type) {
        running = null;
        stopSelf();
    }

    @Override
    public void onDestroy() {
        running = null;
        if (awake != null && awake.isHeld()) awake.release();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
