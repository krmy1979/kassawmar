package com.kassawmar.app;

import android.app.Activity;
import android.app.ActivityOptions;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import com.google.androidbrowserhelper.trusted.LauncherActivity;

import java.lang.ref.WeakReference;

/** The ringing call screen: who is calling, Answer and Decline. Shown over the lock screen. */
public class IncomingCallActivity extends Activity {
    static final String TITLE = "title", TAG = "tag", ID = "id", CONTENT = "content", DELETE = "delete";
    private static WeakReference<IncomingCallActivity> showing = new WeakReference<>(null);
    private final Handler handler = new Handler(Looper.getMainLooper());
    private String tag; private int id;
    private TextView who;

    static void closeIfShowing(String tag, int id) {
        final IncomingCallActivity a = showing.get();
        if (a != null && tag != null && tag.equals(a.tag) && id == a.id) a.handler.post(a::finish);
    }

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON | WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED | WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= 27) { setShowWhenLocked(true); setTurnScreenOn(true); }

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER_HORIZONTAL);
        root.setBackgroundColor(Color.parseColor("#0B1513"));
        root.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
        int pad = dp(28);
        root.setPadding(pad, dp(72), pad, dp(48));

        TextView label = text(getString(R.string.incoming), 16, "#A9C0B7");
        who = text("", 30, "#F1F6F3");
        who.setPadding(0, dp(16), 0, 0);
        root.addView(label);
        root.addView(who);

        View spacer = new View(this);
        root.addView(spacer, new LinearLayout.LayoutParams(1, 0, 1f));

        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER);
        row.setLayoutDirection(View.LAYOUT_DIRECTION_LTR);
        Button decline = round(getString(R.string.decline), "#E0424C");
        Button answer = round(getString(R.string.answer), "#1FAE84");
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, dp(64), 1f);
        lp.setMargins(dp(8), 0, dp(8), 0);
        row.addView(decline, lp);
        row.addView(answer, new LinearLayout.LayoutParams(lp));
        root.addView(row, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        setContentView(root);

        decline.setOnClickListener(v -> finishCall(false));
        answer.setOnClickListener(v -> finishCall(true));
        read(getIntent());
        showing = new WeakReference<>(this);
        handler.postDelayed(this::finish, 60000);           // never stay up forever
    }

    @Override
    protected void onNewIntent(Intent intent) { super.onNewIntent(intent); setIntent(intent); read(intent); }

    private void read(Intent i) {
        tag = i.getStringExtra(TAG); id = i.getIntExtra(ID, 0);
        String t = i.getStringExtra(TITLE);
        who.setText(t == null ? "" : t);
    }

    /** Answer: hand over to the web app exactly as if the notification had been tapped. Decline: just stop ringing. */
    private void finishCall(boolean answer) {
        PendingIntent pi = getIntent().getParcelableExtra(answer ? CONTENT : DELETE);
        boolean sent = false;
        if (pi != null) {
            try {
                if (Build.VERSION.SDK_INT >= 34) {
                    ActivityOptions o = ActivityOptions.makeBasic();
                    o.setPendingIntentBackgroundActivityStartMode(ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED);
                    pi.send(this, 0, null, null, null, null, o.toBundle());
                } else pi.send();
                sent = true;
            } catch (Exception e) { sent = false; }
        }
        if (answer && !sent) startActivity(new Intent(this, LauncherActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null && tag != null) nm.cancel(tag, id);
        finish();
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        if (showing.get() == this) showing = new WeakReference<>(null);
        super.onDestroy();
    }

    private int dp(int v) { return (int) TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics()); }
    private TextView text(String s, int sp, String color) {
        TextView t = new TextView(this);
        t.setText(s); t.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp); t.setTextColor(Color.parseColor(color)); t.setGravity(Gravity.CENTER);
        return t;
    }
    private Button round(String s, String color) {
        Button b = new Button(this);
        b.setText(s); b.setAllCaps(false); b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 20); b.setTextColor(Color.WHITE);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(Color.parseColor(color)); bg.setCornerRadius(dp(32));
        b.setBackground(bg);
        return b;
    }
}
