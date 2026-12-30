package com.mrtpvrest.tpv;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothSocket;
import android.content.Intent;
import android.os.Build;
import android.provider.Settings;
import android.util.Base64;
import android.util.Log;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.IOException;
import java.io.OutputStream;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/** Paired Bluetooth Classic SPP printers speaking ESC/POS. No BLE discovery. */
@CapacitorPlugin(name = "BluetoothPrinter", permissions = {
    @Permission(alias = "scan", strings = { Manifest.permission.BLUETOOTH_SCAN }),
    @Permission(alias = "legacy", strings = { Manifest.permission.ACCESS_FINE_LOCATION }),
    @Permission(alias = "connect", strings = { Manifest.permission.BLUETOOTH_CONNECT })
})
public class BluetoothPrinterPlugin extends Plugin {
    private static final UUID SPP = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");
    private final ThreadPoolExecutor jobs = new ThreadPoolExecutor(
        1, 1, 0, TimeUnit.SECONDS, new ArrayBlockingQueue<>(20));
    private final ScheduledExecutorService timers = Executors.newSingleThreadScheduledExecutor();
    private final Set<PluginCall> pending = ConcurrentHashMap.newKeySet();
    private volatile BluetoothSocket activeSocket;

    private boolean canConnect() {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
            getPermissionState("connect") == PermissionState.GRANTED;
    }

    @SuppressLint("MissingPermission")
    private BluetoothAdapter adapter() {
        BluetoothManager manager = getContext().getSystemService(BluetoothManager.class);
        BluetoothAdapter adapter = manager == null ? null : manager.getAdapter();
        if (adapter == null) throw new IllegalStateException("Este equipo no tiene Bluetooth.");
        if (!adapter.isEnabled()) throw new IllegalStateException("Enciende Bluetooth en los ajustes de Android.");
        return adapter;
    }

    @PluginMethod
    public void listPaired(PluginCall call) {
        if (!canConnect()) {
            requestPermissionForAlias("connect", call, "pairedPermissionResult");
            return;
        }
        resolvePaired(call);
    }

    @PermissionCallback
    private void pairedPermissionResult(PluginCall call) {
        if (!canConnect()) {
            call.reject("Permite el acceso a dispositivos cercanos para usar la impresora Bluetooth.", "PERMISSION_DENIED");
            return;
        }
        resolvePaired(call);
    }

    @SuppressLint("MissingPermission")
    private void resolvePaired(PluginCall call) {
        try {
            JSArray devices = new JSArray();
            for (BluetoothDevice device : adapter().getBondedDevices()) {

                JSObject item = new JSObject();
                item.put("address", device.getAddress());
                item.put("bleOnly", device.getType() == BluetoothDevice.DEVICE_TYPE_LE);
                item.put("name", device.getName() == null ? "Dispositivo Bluetooth" : device.getName());
                devices.put(item);
            }
            JSObject result = new JSObject();
            result.put("devices", devices);
            call.resolve(result);
        } catch (Exception error) {
            call.reject(error.getMessage(), "BLUETOOTH_UNAVAILABLE", error);
        }
    }

    private final android.os.Handler main = new android.os.Handler(android.os.Looper.getMainLooper());
    private android.content.BroadcastReceiver receiver;
    private Runnable deadline;

    private void stopScan() {
        if (deadline != null) main.removeCallbacks(deadline);
        if (receiver == null) return;
        getContext().unregisterReceiver(receiver);
        receiver = null;
        try { adapter().cancelDiscovery(); } catch (RuntimeException ignored) {}
    }

    @PluginMethod
    public void discover(PluginCall call) {
        String[] required = Build.VERSION.SDK_INT >= 31 ? new String[]{"connect","scan"} : new String[]{"legacy"};
        for (String alias : required) {
            if (getPermissionState(alias) != PermissionState.GRANTED) {
                requestPermissionForAliases(required, call, "scanGranted");
                return;
            }
        }
        scanGranted(call);
    }

    @PermissionCallback
    private void scanGranted(PluginCall call) {
        if (!canConnect() || getPermissionState(Build.VERSION.SDK_INT >= 31 ? "scan" : "legacy") != PermissionState.GRANTED) {
            call.reject(Build.VERSION.SDK_INT >= 31 ? "Autoriza Dispositivos cercanos en los permisos del TPV." : "Autoriza y activa la ubicación para buscar en este Android.");
            return;
        }
        main.post(() -> beginScan(call));
    }

    @SuppressLint("MissingPermission")
    private void beginScan(PluginCall call) {
        if (receiver != null || !pending.isEmpty()) { call.reject("Espera a que termine la impresión o búsqueda."); return; }
        try {
            BluetoothAdapter radio = adapter();
            if (radio.isDiscovering()) { call.reject("Android ya está buscando. Espera unos segundos."); return; }
            java.util.Map<String,JSObject> found = new java.util.LinkedHashMap<>();
            deadline = () -> {
                stopScan();
                JSArray list = new JSArray();
                for (JSObject item : found.values()) list.put(item);
                JSObject result = new JSObject();
                result.put("devices", list);
                call.resolve(result);
            };
            android.content.BroadcastReceiver listener = new android.content.BroadcastReceiver() {
                public void onReceive(android.content.Context context, Intent intent) {
                    if (receiver != this) return;
                    try {
                        if (BluetoothAdapter.ACTION_DISCOVERY_FINISHED.equals(intent.getAction())) { deadline.run(); return; }
                        BluetoothDevice d = intent.getParcelableExtra(BluetoothDevice.EXTRA_DEVICE);
                        if (d == null || d.getBondState() == BluetoothDevice.BOND_BONDED) return;
                        JSObject item = new JSObject();
                        item.put("address", d.getAddress());
                        item.put("name", d.getName() == null ? "Dispositivo Bluetooth" : d.getName());
                        item.put("bleOnly", d.getType() == BluetoothDevice.DEVICE_TYPE_LE);
                        found.put(d.getAddress(), item);
                    } catch (RuntimeException e) { stopScan(); call.reject("Revisa Bluetooth y los permisos del TPV."); }
                }
            };
            android.content.IntentFilter filter = new android.content.IntentFilter(BluetoothDevice.ACTION_FOUND);
            filter.addAction(BluetoothAdapter.ACTION_DISCOVERY_FINISHED);
            if (Build.VERSION.SDK_INT >= 33) getContext().registerReceiver(listener, filter, android.content.Context.RECEIVER_EXPORTED);
            else getContext().registerReceiver(listener, filter);
            receiver = listener;
            if (!radio.startDiscovery()) throw new IllegalStateException("No se pudo buscar. Revisa Bluetooth y la ubicación en Android.");
            main.postDelayed(deadline, 18000);
        } catch (RuntimeException e) { stopScan(); call.reject(e.getMessage()); }
    }

    @PluginMethod
    @SuppressLint("MissingPermission")
    public void pair(PluginCall call) {
        try {
            BluetoothAdapter radio = adapter();
            try { radio.cancelDiscovery(); } catch (RuntimeException ignored) {}
            BluetoothDevice device = radio.getRemoteDevice(call.getString("address", ""));
            if (device.getBondState() == BluetoothDevice.BOND_BONDED) {
                call.resolve();
                return;
            }
            if (device.getBondState() == BluetoothDevice.BOND_NONE && !device.createBond()) {
                tryInsecureHandshake(call, device);
                return;
            }
            main.post(new Runnable() {
                int attempts = 0;
                public void run() {
                    try {
                        int state = device.getBondState();
                        if (state == BluetoothDevice.BOND_BONDED) { call.resolve(); return; }
                        if (++attempts > 90 || (attempts > 4 && state == BluetoothDevice.BOND_NONE)) {
                            // Dual-mode thermal printers (e.g. Zhuhai Jieli 0x05D6) often time out
                            // on MITM createBond() but bond cleanly via Just Works on insecure SPP.
                            tryInsecureHandshake(call, device);
                            return;
                        }
                        main.postDelayed(this, 500);
                    } catch (RuntimeException e) { call.reject("Revisa los permisos Bluetooth."); }
                }
            });
        } catch (RuntimeException e) { call.reject("No se pudo vincular. Abre los ajustes Bluetooth."); }
    }

    @SuppressLint("MissingPermission")
    private void tryInsecureHandshake(PluginCall call, BluetoothDevice device) {
        pending.add(call);
        try {
            jobs.execute(() -> {
                BluetoothSocket socket = null;
                ScheduledFuture<?> timeout = null;
                AtomicBoolean expired = new AtomicBoolean(false);
                try {
                    BluetoothAdapter radio = adapter();
                    try { radio.cancelDiscovery(); } catch (RuntimeException ignored) {}
                    timeout = timers.schedule(() -> { expired.set(true); close(activeSocket); }, 15, TimeUnit.SECONDS);
                    socket = connectWithFallbacks(device, expired);
                    if (pending.remove(call)) call.resolve();
                } catch (Exception err) {
                    if (err instanceof InterruptedException) Thread.currentThread().interrupt();
                    if (pending.remove(call)) {
                        call.reject("No se confirmó la vinculación. Revisa el PIN y los ajustes de Android.");
                    }
                } finally {
                    if (timeout != null) timeout.cancel(false);
                    close(socket);
                    activeSocket = null;
                }
            });
        } catch (RuntimeException err) {
            pending.remove(call);
            call.reject("No se confirmó la vinculación. Revisa el PIN y los ajustes de Android.");
        }
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        try {
            getContext().startActivity(new Intent(Settings.ACTION_BLUETOOTH_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            call.resolve();
        } catch (Exception error) {
            call.reject("No se pudieron abrir los ajustes Bluetooth.", error);
        }
    }

    @PluginMethod
    public void print(PluginCall call) {
        if (!canConnect()) {
            call.reject("Abre la configuración de impresoras y permite dispositivos cercanos.", "PERMISSION_DENIED");
            return;
        }
        String address = call.getString("address", "");
        String encoded = call.getString("data", "");
        if (!BluetoothAdapter.checkBluetoothAddress(address) || encoded.length() > 1400000) {
            call.reject("Dirección Bluetooth o ticket inválido.", "INVALID_ARGUMENT");
            return;
        }
        final byte[] bytes;
        try {
            bytes = Base64.decode(encoded, Base64.DEFAULT);
            if (bytes.length == 0 || bytes.length > 1024 * 1024) throw new IllegalArgumentException();
        } catch (IllegalArgumentException error) {
            call.reject("El ticket está vacío o es demasiado grande.", "INVALID_ARGUMENT");
            return;
        }
        pending.add(call);
        try {
            jobs.execute(() -> send(call, address, bytes));
        } catch (RuntimeException error) {
            pending.remove(call);
            call.reject("Hay demasiados tickets pendientes. Espera y vuelve a intentar.", "QUEUE_FULL");
        }
    }

    @SuppressLint("MissingPermission")
    private BluetoothSocket connectWithFallbacks(BluetoothDevice device, AtomicBoolean expired) throws IOException, InterruptedException {
        boolean bonded = device.getBondState() == BluetoothDevice.BOND_BONDED;
        IOException lastError = null;
        // Bonded devices try secure SPP first, then insecure SPP, then direct RFCOMM channel 1.
        // Unbonded dual-mode thermal printers (e.g. Zhuhai Jieli 0x05D6) reject MITM bonding,
        // so try insecure SPP and direct insecure channel 1 first without requiring Android bonding.
        String[] strategies = bonded
            ? new String[] { "secure_spp", "insecure_spp", "insecure_ch1" }
            : new String[] { "insecure_spp", "insecure_ch1", "secure_spp" };

        for (int i = 0; i < strategies.length; i++) {
            if (expired.get() || jobs.isShutdown()) {
                throw lastError != null ? lastError : new IOException("Tiempo de espera agotado.");
            }
            String mode = strategies[i];
            BluetoothSocket candidate = null;
            try {
                if ("secure_spp".equals(mode)) {
                    candidate = device.createRfcommSocketToServiceRecord(SPP);
                } else if ("insecure_spp".equals(mode)) {
                    candidate = device.createInsecureRfcommSocketToServiceRecord(SPP);
                } else {
                    candidate = (BluetoothSocket) device.getClass()
                        .getMethod("createInsecureRfcommSocket", int.class)
                        .invoke(device, 1);
                }
                if (candidate == null) continue;
                activeSocket = candidate;
                Log.i("BluetoothPrinter", "Connecting " + device.getAddress() + " via " + mode + " (bonded=" + bonded + ")");
                candidate.connect();
                Log.i("BluetoothPrinter", "Connected " + device.getAddress() + " via " + mode);
                return candidate;
            } catch (Exception err) {
                close(candidate);
                activeSocket = null;
                lastError = (err instanceof IOException) ? (IOException) err : new IOException(err.getMessage(), err);
                Log.w("BluetoothPrinter", "Mode " + mode + " failed for " + device.getAddress() + ": " + err.getMessage());
                if (i + 1 < strategies.length && !expired.get() && !jobs.isShutdown()) {
                    Thread.sleep(350);
                }
            }
        }
        throw lastError != null ? lastError : new IOException("No se pudo abrir canal RFCOMM.");
    }

    @SuppressLint("MissingPermission")
    private void send(PluginCall call, String address, byte[] bytes) {
        BluetoothSocket socket = null;
        ScheduledFuture<?> timeout = null;
        AtomicBoolean expired = new AtomicBoolean(false);
        boolean writing = false;
        try {
            BluetoothAdapter radio = adapter();
            try { radio.cancelDiscovery(); } catch (RuntimeException ignored) {}
            BluetoothDevice device = radio.getRemoteDevice(address);
            timeout = timers.schedule(() -> { expired.set(true); close(activeSocket); }, 30, TimeUnit.SECONDS);
            // Blocking connect/write stays off the UI thread. Closing the socket
            // aborts both operations when the deadline is reached.
            socket = connectWithFallbacks(device, expired);
            OutputStream output = socket.getOutputStream();
            writing = true;
            for (int offset = 0; offset < bytes.length; offset += 512) {
                if (expired.get()) throw new IOException("Tiempo de espera agotado.");
                output.write(bytes, offset, Math.min(512, bytes.length - offset));
                output.flush();
                Thread.sleep(15);
            }
            // Allow the final short chunk to drain before closing RFCOMM.
            Thread.sleep(200);
            if (expired.get()) throw new IOException("Tiempo de espera agotado.");
            if (pending.remove(call)) call.resolve();
        } catch (Exception error) {
            if (error instanceof InterruptedException) Thread.currentThread().interrupt();
            String message = writing
                ? "La impresión se interrumpió. Revisa si salió el ticket antes de volver a imprimir."
                : "No se pudo conectar. Confirma que la impresora esté encendida, cerca y libre en otro equipo.";
            // CONNECT_FAILED = no se envió ni un byte (p.ej. otra tablet tiene la
            // impresora ocupada): el JS puede reintentar sin duplicar el ticket.
            String code = writing ? "BLUETOOTH_PRINT_FAILED" : "BLUETOOTH_CONNECT_FAILED";
            if (error instanceof IllegalStateException) {
                message = error.getMessage();
                code = "BLUETOOTH_UNAVAILABLE";
            }
            if (pending.remove(call)) call.reject(message, code, error);
        } finally {
            if (timeout != null) timeout.cancel(false);
            close(socket);
            activeSocket = null;
        }
    }

    private static void close(BluetoothSocket socket) {
        if (socket != null) try { socket.close(); } catch (IOException ignored) { }
    }

    @Override
    protected void handleOnDestroy() {
        stopScan();
        main.removeCallbacksAndMessages(null);
        jobs.shutdownNow();
        timers.shutdownNow();
        close(activeSocket);
        for (PluginCall call : pending) {
            if (pending.remove(call)) call.reject("Se cerró el TPV durante la impresión. Revisa el último ticket.", "APP_CLOSED");
        }
        super.handleOnDestroy();
    }
}
