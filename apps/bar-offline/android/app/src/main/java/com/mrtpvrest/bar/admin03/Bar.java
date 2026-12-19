package com.mrtpvrest.bar.admin03;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.os.Bundle;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/** Offline-first Android transport. The WebView never loads remote webpages. */
public final class Bar extends Activity {
    private static final String API = "https://api.mrtpvrest.com/api";
    private static final String BACKUPS = "/retail-offline-backups";
    private static final String KEY_ALIAS = "mrtpv_bar_cloud_v4";
    private static final String B64_PREFIX = "BAR4";
    private static final int MAX_RAW = 18 * 1024 * 1024;
    private static final int MAX_HTTP = 32 * 1024 * 1024;
    private final ExecutorService network = Executors.newSingleThreadExecutor();
    private final ExecutorService files = Executors.newSingleThreadExecutor();
    private String exportSnapshot;
    private static final int EXPORT_LOCAL=201, IMPORT_LOCAL=202;
    private final SecureRandom random = new SecureRandom();
    private SQLiteDatabase db;
    private WebView web;
    private JSONObject restoreCandidate;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        db = openOrCreateDatabase("bar.db", MODE_PRIVATE, null);
        db.enableWriteAheadLogging();
        db.execSQL("PRAGMA synchronous=FULL");
        db.execSQL("CREATE TABLE IF NOT EXISTS session(id INTEGER PRIMARY KEY, data TEXT NOT NULL)");
        db.execSQL("CREATE TABLE IF NOT EXISTS local_history(revision INTEGER PRIMARY KEY, data TEXT NOT NULL)");
        db.execSQL("CREATE TABLE IF NOT EXISTS cloud_pending(id INTEGER PRIMARY KEY, revision INTEGER NOT NULL, store_id TEXT NOT NULL, body TEXT NOT NULL)");
        web = new WebView(this);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.getSettings().setAllowFileAccessFromFileURLs(false);
        web.getSettings().setAllowUniversalAccessFromFileURLs(false);
        web.getSettings().setBlockNetworkLoads(true);
        web.setWebChromeClient(new WebChromeClient());
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest req) { return true; }
            @Override public boolean shouldOverrideUrlLoading(WebView v, String url) { return true; }
        });
        web.addJavascriptInterface(new Bridge(), "BarDevice");
        setContentView(web);
        web.loadUrl("file:///android_asset/bar.html");
    }
    @Override protected void onResume() {
        super.onResume();
        if (web != null) web.evaluateJavascript("if(window.barAppResumed)window.barAppResumed()", null);
    }
    @Override protected void onDestroy() {
        network.shutdown();files.shutdown();
        if (web != null) { web.removeJavascriptInterface("BarDevice"); web.destroy(); }
        super.onDestroy();
    }
    private synchronized String readRaw() {
        try (Cursor c = db.rawQuery("SELECT data FROM session WHERE id=1", null)) {
            return c.moveToFirst() ? c.getString(0) : "[]";
        }
    }
    private synchronized boolean writeRaw(String data) {
        try {
            if(data == null || data.length() > 48*1024*1024) return false;
            JSONObject next = new JSONObject(data);
            long revision = next.optLong("revision", -1);
            if(next.optInt("version") != 3 || revision < 1 || !next.has("db") || !next.has("orders")) return false;
            db.beginTransaction();
            try {
                String previous = readRaw();
                JSONObject old = previous.startsWith("{") ? new JSONObject(previous) : null;
                long oldRevision = old == null ? 0 : old.optLong("revision",0);
                if (revision <= oldRevision) return false;
                if (old != null && (oldRevision == 0 || revision % 25 == 0 || next.optBoolean("restored",false))) {
                    db.execSQL("INSERT OR REPLACE INTO local_history(revision,data) VALUES(?,?)",new Object[]{oldRevision, previous});
                    db.execSQL("DELETE FROM local_history WHERE revision NOT IN (SELECT revision FROM local_history ORDER BY revision DESC LIMIT 3)");
                }
                db.execSQL("INSERT OR REPLACE INTO session(id,data) VALUES(1,?)",new Object[]{data});
                db.setTransactionSuccessful();
                return true;
            } finally {db.endTransaction();}
        } catch(Exception e) {return false;}
    }
    private byte[] randomBytes(int n) { byte[] b = new byte[n];random.nextBytes(b);return b; }
    private static String b64(byte[] b) { return Base64.encodeToString(b,Base64.URL_SAFE|Base64.NO_WRAP|Base64.NO_PADDING); }
    private static byte[] unb64(String s) { return Base64.decode(s,Base64.URL_SAFE|Base64.NO_WRAP|Base64.NO_PADDING); }
    private static byte[] utf(String s) { return s.getBytes(StandardCharsets.UTF_8); }
    private static String sha(String s) throws Exception {
        byte[] bytes=MessageDigest.getInstance("SHA-256").digest(utf(s));StringBuilder out=new StringBuilder();
        for(byte b:bytes)out.append(String.format(java.util.Locale.ROOT,"%02x",b&255));return out.toString();
    }
    private static boolean idOk(String s) {return s != null && s.matches("bar_[a-f0-9-]{36}");}
    private String newId() {return "bar_"+UUID.randomUUID();}
    private SharedPreferences prefs() {return getSharedPreferences("bar_cloud_v4",Context.MODE_PRIVATE);}
    private SecretKey keystoreKey() throws Exception {
        KeyStore ks=KeyStore.getInstance("AndroidKeyStore");ks.load(null);
        if(!ks.containsAlias(KEY_ALIAS)){
            KeyGenerator gen=KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore");
            gen.init(new KeyGenParameterSpec.Builder(KEY_ALIAS,KeyProperties.PURPOSE_ENCRYPT|KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build());
            gen.generateKey();
        }
        return (SecretKey)ks.getKey(KEY_ALIAS,null);
    }
    private synchronized JSONObject secret() throws Exception {
        String stored=prefs().getString("encrypted",null);if(stored==null)return null;
        String[] parts=stored.split("\\.",2);
        Cipher c=Cipher.getInstance("AES/GCM/NoPadding");c.init(Cipher.DECRYPT_MODE,keystoreKey(),new GCMParameterSpec(128,unb64(parts[0])));
        c.updateAAD(utf("mrtpvrest-bar-v4-secret"));
        return new JSONObject(new String(c.doFinal(unb64(parts[1])),StandardCharsets.UTF_8));
    }
    private synchronized void saveSecret(JSONObject s) throws Exception {
        Cipher c=Cipher.getInstance("AES/GCM/NoPadding");c.init(Cipher.ENCRYPT_MODE,keystoreKey());
        c.updateAAD(utf("mrtpvrest-bar-v4-secret"));
        String value=b64(c.getIV())+"."+b64(c.doFinal(utf(s.toString())));
        if(!prefs().edit().putString("encrypted",value).commit())throw new Exception("No se pudo proteger la vinculación.");
    }
    private JSONObject request(String method,String endpoint,String token,String body,String tenant) throws Exception {
        return requestUrl(method, new URL(API+endpoint),token,body,tenant,false);
    }
    private JSONObject requestUrl(String method, URL url, String token, String body, String tenant,boolean download) throws Exception {
        if(!"https".equals(url.getProtocol()) || (download ? !"lhkzogxrqcrrwoprydhg.supabase.co".equals(url.getHost()) : !"api.mrtpvrest.com".equals(url.getHost())))throw new Exception("Destino de red no autorizado.");
        if(download && !(url.getPath().startsWith("/storage/v1/object/sign/retail-offline-backups/")||url.getPath().startsWith("/storage/v1/object/sign/")))throw new Exception("Ruta de respaldo inválida.");
        HttpURLConnection conn=(HttpURLConnection)url.openConnection();
        conn.setInstanceFollowRedirects(false);conn.setConnectTimeout(12000);conn.setReadTimeout(25000);conn.setRequestMethod(method);
        conn.setRequestProperty("Accept","application/json");
        if(token!=null && !token.isEmpty())conn.setRequestProperty("Authorization","Bearer "+token);
        if(tenant!=null && !tenant.isEmpty())conn.setRequestProperty("x-restaurant-id",tenant);
        try{
            if(body!=null){byte[] bytes=utf(body);if(bytes.length>MAX_HTTP)throw new Exception("El respaldo excede el límite. Conserva una copia local.");conn.setDoOutput(true);conn.setRequestProperty("Content-Type","application/json");conn.setFixedLengthStreamingMode(bytes.length);try(OutputStream out=conn.getOutputStream()){out.write(bytes);}}
            int code=conn.getResponseCode();
            if(code<200||code>=300)throw new CloudError(code);
            try(InputStream in=conn.getInputStream(); ByteArrayOutputStream out=new ByteArrayOutputStream()){
                byte[] b=new byte[8192];int n;while((n=in.read(b))!=-1){if(out.size()+n>MAX_HTTP)throw new Exception("Respuesta demasiado grande.");out.write(b,0,n);}
                String content=out.toString("UTF-8");
                return content.trim().startsWith("[")?new JSONObject().put("items",new JSONArray(content)):new JSONObject(content);
            }
        }finally{conn.disconnect();}
    }
    private static final class CloudError extends Exception {
        final int status;CloudError(int status){super("Servicio de respaldo HTTP "+status);this.status=status;}
    }
    private JSONObject login(JSONObject args) throws Exception {
        JSONObject response=request("POST","/auth/login",null,new JSONObject().put("email",args.getString("email").trim()).put("password",args.getString("password")).toString(),null);
        JSONObject user=response.getJSONObject("user");
        String role=user.optString("role","");
        if(!role.equals("ADMIN")&&!role.equals("OWNER")&&!role.equals("MANAGER")&&!role.equals("SUPER_ADMIN"))throw new Exception("La cuenta no está autorizada para respaldos.");
        if(user.optString("restaurantId","").isEmpty())throw new Exception("La cuenta no está asociada a un restaurante.");
        return response;
    }
    private JSONObject register(JSONObject login,JSONObject scope) throws Exception {
        JSONObject user=login.getJSONObject("user");String restaurant=user.getString("restaurantId");
        if(scope.has("restaurant")&&!restaurant.equals(scope.optString("restaurant")))throw new Exception("El respaldo pertenece a otro restaurante.");
        JSONObject auth=request("POST",BACKUPS+"/register",login.getString("accessToken"),
              new JSONObject().put("installationId",scope.getString("installation")).put("localStoreId",scope.getString("store")).toString(),restaurant);
        scope.put("token",auth.getString("backupToken"));scope.put("restaurant",restaurant);
        return scope;
    }
    private String recoveryCode(JSONObject s) throws Exception {return B64_PREFIX+"."+s.getString("installation")+"."+s.getString("store")+"."+s.getString("key");}
    private JSONObject status() throws Exception {
        JSONObject s=secret();
        return new JSONObject().put("linked",s!=null&&!s.optString("token","").isEmpty()).put("hasIdentity",s!=null).put("lastRevision",s==null?0:s.optLong("lastRevision",0)).put("storedAt",s==null?"":s.optString("storedAt","")).put("store",s==null?"":s.optString("store",""));
    }
    private String snapshotBody(JSONObject s,String raw,long revision) throws Exception {
        byte[] plain=utf(raw);if(plain.length>MAX_RAW)throw new Exception("La copia supera 18 MB. Exporta un respaldo local antes de continuar.");
        byte[] iv=randomBytes(12);String store=s.getString("store");
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE,new SecretKeySpec(unb64(s.getString("key")),"AES"),new GCMParameterSpec(128,iv));
        cipher.updateAAD(utf(store+"|"+revision));
        String encrypted=b64(cipher.doFinal(plain));
        // ASCII/base64url values; exact JSON string matches server JSON.stringify for the checksum.
        String snapshot="{\"format\":\"mrtpv-retail-local\",\"version\":1,\"store\":{\"id\":\""+store+"\",\"revision\":"+revision+"},\"records\":[{\"storeId\":\""+store+"\",\"id\":\"bar_snapshot\",\"type\":\"mrtpv-bar-encrypted-v1\",\"iv\":\""+b64(iv)+"\",\"ciphertext\":\""+encrypted+"\"}]}";
        return "{\"snapshot\":"+snapshot+",\"checksum\":\""+sha(snapshot)+"\"}";
    }
    private String pending(JSONObject s, String raw, long revision) throws Exception {
        String store=s.getString("store");
        synchronized(this){try(Cursor c=db.rawQuery("SELECT body FROM cloud_pending WHERE id=1 AND revision=? AND store_id=?",new String[]{Long.toString(revision),store})){
            if(c.moveToFirst())return c.getString(0);
        }}
        String body=snapshotBody(s,raw,revision);
        synchronized(this){db.execSQL("INSERT OR REPLACE INTO cloud_pending(id,revision,store_id,body) VALUES(1,?,?,?)",new Object[]{revision,store,body});}
        return body;
    }
    private JSONObject upload() throws Exception {
        JSONObject s=secret();
        if(s==null||s.optString("token","").isEmpty())throw new Exception("Vincula una cuenta de respaldo.");
        String raw=readRaw();JSONObject doc=new JSONObject(raw);long revision=doc.getLong("revision");
        if(revision<=s.optLong("lastRevision",0))return status();
        String body=pending(s,raw,revision);
        JSONObject response=request("POST",BACKUPS+"/snapshot",s.getString("token"),body,null);
        String expected=new JSONObject(body).getString("checksum");
        if(response.optLong("revision")!=revision||!expected.equals(response.optString("checksum")))throw new Exception("El servidor no confirmó la integridad de la copia.");
        s.put("lastRevision",revision);s.put("storedAt",response.optString("storedAt",""));saveSecret(s);
        synchronized(this){db.execSQL("DELETE FROM cloud_pending WHERE id=1 AND revision=? AND store_id=?",new Object[]{revision,s.getString("store")});}
        return status();
    }
    private JSONObject recover(JSONObject args) throws Exception {
        String[] v=args.getString("code").trim().split("\\.");
        if(v.length!=4||!B64_PREFIX.equals(v[0])||!idOk(v[1])||!idOk(v[2])||unb64(v[3]).length!=32)throw new Exception("Código de recuperación inválido.");
        JSONObject scope=new JSONObject().put("installation",v[1]).put("store",v[2]).put("key",v[3]);
        JSONObject current=secret();
        if(current!=null && !current.optString("store").equals(v[2]))throw new Exception("Este dispositivo ya tiene otro respaldo vinculado. Usa un dispositivo nuevo para recuperarlo.");
        register(login(args),scope);
        JSONObject latest=request("GET",BACKUPS+"/latest",scope.getString("token"),null,null);
        JSONObject snap=requestUrl("GET",new URL(latest.getString("url")),null,null,null,true);
        JSONObject st=snap.getJSONObject("store");long rev=st.getLong("revision");
        JSONArray records=snap.getJSONArray("records");
        if(!"mrtpv-retail-local".equals(snap.optString("format"))||snap.optInt("version")!=1||!scope.getString("store").equals(st.getString("id"))||records.length()!=1)throw new Exception("El respaldo no corresponde a Bar.");
        JSONObject rec=records.getJSONObject(0);
        if(!"mrtpv-bar-encrypted-v1".equals(rec.optString("type"))||!scope.getString("store").equals(rec.optString("storeId")))throw new Exception("El respaldo no corresponde a Bar.");
        Cipher c=Cipher.getInstance("AES/GCM/NoPadding");c.init(Cipher.DECRYPT_MODE,new SecretKeySpec(unb64(scope.getString("key")),"AES"),new GCMParameterSpec(128,unb64(rec.getString("iv"))));
        c.updateAAD(utf(scope.getString("store")+"|"+rev));
        JSONObject data=new JSONObject(new String(c.doFinal(unb64(rec.getString("ciphertext"))),StandardCharsets.UTF_8));
        if(data.optLong("revision")!=rev||data.optInt("version")!=3)throw new Exception("La integridad del respaldo no coincide.");
        scope.put("lastRevision",rev);scope.put("storedAt","");restoreCandidate=scope;
        return new JSONObject().put("data",data).put("revision",rev);
    }
    private JSONObject cloudAction(String action,JSONObject args) throws Exception {
        switch(action){
            case "status": return status();
            case "pair": {
                JSONObject s=secret();
                if(s==null)s=new JSONObject().put("installation",newId()).put("store",newId()).put("key",b64(randomBytes(32))).put("lastRevision",0);
                register(login(args),s);saveSecret(s);
                return status().put("recoveryCode",recoveryCode(s));
            }
            case "upload": return upload();
            case "recoveryCode": {JSONObject s=secret();if(s==null)throw new Exception("Vincula primero la cuenta.");return new JSONObject().put("code",recoveryCode(s));}
            case "pause": {JSONObject s=secret();if(s!=null){s.remove("token");saveSecret(s);}return status();}
            case "recover": return recover(args);
            case "commitRestore": {
                if(restoreCandidate==null)throw new Exception("No hay recuperación pendiente.");
                saveSecret(restoreCandidate);restoreCandidate=null;
                synchronized(this){db.execSQL("DELETE FROM cloud_pending");}
                return status();
            }
            case "cancelRestore": restoreCandidate=null;return status();
            default: throw new Exception("Operación de respaldo desconocida.");
        }
    }
    private void result(String id,JSONObject payload) {
        runOnUiThread(()->{if(!isFinishing()&&web!=null)web.evaluateJavascript("if(window.barCloudResult)window.barCloudResult("+JSONObject.quote(id)+","+payload.toString()+")",null);});
    }
    private void localFileResult(String action,boolean ok,String detail) {
        runOnUiThread(()->{if(!isFinishing()&&web!=null)web.evaluateJavascript("if(window.barLocalFileResult)window.barLocalFileResult("+JSONObject.quote(action)+","+ok+","+JSONObject.quote(detail==null?"":detail)+")",null);});
    }
    @Override protected void onActivityResult(int requestCode,int resultCode,Intent data) {
        super.onActivityResult(requestCode,resultCode,data);
        if(requestCode!=EXPORT_LOCAL&&requestCode!=IMPORT_LOCAL)return;
        if(resultCode!=RESULT_OK||data==null||data.getData()==null){exportSnapshot=null;return;}
        final Uri uri=data.getData();final String snapshot=exportSnapshot;exportSnapshot=null;
        files.execute(()->{
            try {
                if(requestCode==EXPORT_LOCAL){
                    if(snapshot==null)throw new Exception("No hay una copia pendiente.");
                    try(OutputStream out=getContentResolver().openOutputStream(uri,"wt")){if(out==null)throw new Exception("No se pudo abrir el destino.");out.write(utf(snapshot));out.flush();}
                    localFileResult("export",true,"Respaldo guardado en el archivo seleccionado.");
                }else{
                    try(InputStream in=getContentResolver().openInputStream(uri);ByteArrayOutputStream out=new ByteArrayOutputStream()){
                        if(in==null)throw new Exception("No se pudo abrir el archivo.");
                        byte[] buf=new byte[8192];int n;while((n=in.read(buf))!=-1){if(out.size()+n>48*1024*1024)throw new Exception("El archivo excede el límite local.");out.write(buf,0,n);}
                        localFileResult("import",true,out.toString("UTF-8"));
                    }
                }
            }catch(Exception e){localFileResult(requestCode==EXPORT_LOCAL?"export":"import",false,e.getMessage());}
        });
    }
    private synchronized String historyList(){
        try(Cursor c=db.rawQuery("SELECT revision FROM local_history ORDER BY revision DESC",null)){
            JSONArray a=new JSONArray();while(c.moveToNext())a.put(c.getLong(0));return a.toString();
        }catch(Exception e){return "[]";}
    }
    private synchronized String historyGet(long revision){
        try(Cursor c=db.rawQuery("SELECT data FROM local_history WHERE revision=?",new String[]{Long.toString(revision)})){return c.moveToFirst()?c.getString(0):"";}
    }
    public final class Bridge {
        @JavascriptInterface public String read(){try{return readRaw();}catch(Exception e){return "!READ_ERROR!";}}
        @JavascriptInterface public boolean store(String raw){return writeRaw(raw);}
        @JavascriptInterface public String history(){return historyList();}
        @JavascriptInterface public String historyData(long revision){return historyGet(revision);}
        @JavascriptInterface public void exportLocal(){
            try{exportSnapshot=readRaw();}catch(Exception e){localFileResult("export",false,"No se pudo leer la copia local.");return;}
            runOnUiThread(()->{try{Intent intent=new Intent(Intent.ACTION_CREATE_DOCUMENT);intent.addCategory(Intent.CATEGORY_OPENABLE);intent.setType("application/json");intent.putExtra(Intent.EXTRA_TITLE,"MRTPV-Bar-respaldo-"+System.currentTimeMillis()+".json");startActivityForResult(intent,EXPORT_LOCAL);}catch(Exception e){localFileResult("export",false,"No se pudo abrir el selector de archivos.");}});
        }
        @JavascriptInterface public void importLocal(){
            runOnUiThread(()->{try{Intent intent=new Intent(Intent.ACTION_OPEN_DOCUMENT);intent.addCategory(Intent.CATEGORY_OPENABLE);intent.setType("*/*");startActivityForResult(intent,IMPORT_LOCAL);}catch(Exception e){localFileResult("import",false,"No se pudo abrir el selector de archivos.");}});
        }
        @JavascriptInterface public void cloud(String id,String action,String json){
            if(id==null||!id.matches("[a-zA-Z0-9_-]{1,80}"))return;
            network.execute(()->{JSONObject payload=new JSONObject();try{payload.put("ok",true).put("result",cloudAction(action,new JSONObject(json==null?"{}":json)));}catch(Exception e){try{String message=e instanceof CloudError?(e.getMessage()+" · La caja continúa offline."):(e instanceof java.io.IOException?"Sin conexión o servidor no disponible.":e.getMessage());payload.put("ok",false).put("error",message==null?"Respaldo pendiente.":message).put("status",e instanceof CloudError?((CloudError)e).status:0);}catch(Exception ignored){}}result(id,payload);});
        }
        @JavascriptInterface public void catalog(String json){
            network.execute(()->{JSONObject data=null;try{JSONObject a=login(new JSONObject(json));JSONObject u=a.getJSONObject("user");JSONObject menuResponse=request("GET","/menu/items",a.getString("accessToken"),null,u.getString("restaurantId"));JSONArray items=menuResponse.optJSONArray("items");if(items==null)items=new JSONArray();JSONArray clean=new JSONArray();for(int i=0;i<items.length();i++){JSONObject p=items.optJSONObject(i);if(p!=null&&p.has("name")&&p.has("price"))clean.put(new JSONObject().put("name",p.optString("name")).put("price",p.optDouble("price")));}data=new JSONObject().put("role",u.optString("role")).put("items",clean);}catch(Exception ignored){}final String js=data==null?"null":data.toString();runOnUiThread(()->{if(!isFinishing())web.evaluateJavascript("showCatalog("+js+")",null);});});
        }
        @JavascriptInterface public void printTicket(){runOnUiThread(()->{PrintManager pm=(PrintManager)getSystemService(Context.PRINT_SERVICE);if(pm!=null)pm.print("MRTPVREST Bar",web.createPrintDocumentAdapter("Cuenta Bar"),new PrintAttributes.Builder().build());});}
    }
}
