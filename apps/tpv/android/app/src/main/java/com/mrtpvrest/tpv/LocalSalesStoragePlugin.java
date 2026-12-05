package com.mrtpvrest.tpv;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONObject;

/** App-private durable store, independent of Android WebView storage and OTA assets. */
@CapacitorPlugin(name = "LocalSalesStorage")
public class LocalSalesStoragePlugin extends Plugin {
    private static final String KEY = "tpv-offline-store";
    private Database database;

    private static class Database extends SQLiteOpenHelper {
        Database(Context context) {
            super(context, "mrtpvrest-local-sales.db", null, 1);
        }
        @Override public void onCreate(SQLiteDatabase db) {
            db.execSQL("CREATE TABLE snapshots (name TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL)");
        }
        @Override public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) {
            throw new IllegalStateException("Unsupported sales database migration");
        }
        @Override public void onDowngrade(SQLiteDatabase db, int oldVersion, int newVersion) {
            throw new IllegalStateException("Unsupported sales database downgrade");
        }
    }

    private synchronized Database helper() {
        if (database == null) database = new Database(getContext().getApplicationContext());
        return database;
    }

    @PluginMethod
    public synchronized void read(PluginCall call) {
        try (Cursor cursor = helper().getReadableDatabase().query(
                "snapshots", new String[]{"payload"}, "name = ?",
                new String[]{KEY}, null, null, null)) {
            JSObject result = new JSObject();
            result.put("value", cursor.moveToFirst() ? cursor.getString(0) : JSONObject.NULL);
            call.resolve(result);
        } catch (Exception e) {
            call.reject("No se pudo leer la base local de ventas", e);
        }
    }

    @PluginMethod
    public synchronized void write(PluginCall call) {
        String value = call.getString("value");
        if (value == null) { call.reject("Falta el snapshot"); return; }
        try {
            JSONObject state = new JSONObject(value).getJSONObject("state");
            state.getJSONArray("queue");
            state.getJSONObject("orders");
            SQLiteDatabase db = helper().getWritableDatabase();
            db.beginTransaction();
            try {
                ContentValues row = new ContentValues();
                row.put("name", KEY);
                row.put("payload", value);
                if (db.insertWithOnConflict("snapshots", null, row,
                        SQLiteDatabase.CONFLICT_REPLACE) == -1) {
                    throw new IllegalStateException("No se pudo guardar el snapshot");
                }
                db.setTransactionSuccessful();
            } finally {
                db.endTransaction();
            }
            call.resolve();
        } catch (Exception e) {
            call.reject("No se pudo guardar la base local de ventas", e);
        }
    }
}
