package fr.moodleplus.app;

import java.io.BufferedReader;
import java.io.Closeable;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Local web server: /file/<n>?size=<bytes>, /missing (404) and /refused (error in JSON, like Moodle). */
final class FakeMoodle implements Closeable {

    final List<String> requests = new CopyOnWriteArrayList<>();
    volatile long delayMs = 0;
    private final ServerSocket server = new ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"));
    private final ExecutorService workers = Executors.newCachedThreadPool();

    FakeMoodle() throws IOException {
        workers.execute(() -> {
            while (!server.isClosed()) {
                try {
                    Socket socket = server.accept();
                    workers.execute(() -> answer(socket));
                } catch (IOException e) {
                    return; // closed
                }
            }
        });
    }

    String url(String path) {
        return "http://127.0.0.1:" + server.getLocalPort() + path;
    }

    /** Content of a file: different for each number. */
    static byte[] content(int number, int size) {
        byte[] body = new byte[size];
        for (int i = 0; i < size; i++) body[i] = (byte) (number + i);
        return body;
    }

    private void answer(Socket socket) {
        try (Socket s = socket; OutputStream out = s.getOutputStream()) {
            BufferedReader in = new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.US_ASCII));
            String path = in.readLine().split(" ")[1];
            for (String line = in.readLine(); line != null && !line.isEmpty(); ) line = in.readLine();
            requests.add(path);
            Thread.sleep(delayMs);
            if (path.startsWith("/file/")) {
                String[] parts = path.substring(6).split("\\?size=");
                send(out, "200 OK", "application/pdf", content(Integer.parseInt(parts[0]), Integer.parseInt(parts[1])));
            } else if (path.equals("/refused")) {
                send(out, "200 OK", "application/json", "{\"error\":\"No access\",\"errorcode\":\"nopermission\"}".getBytes(StandardCharsets.UTF_8));
            } else {
                send(out, "404 Not Found", "text/html", "Not found".getBytes(StandardCharsets.UTF_8));
            }
        } catch (IOException | InterruptedException e) {
            // the phone hung up
        }
    }

    private static void send(OutputStream out, String status, String type, byte[] body) throws IOException {
        out.write(("HTTP/1.1 " + status + "\r\nContent-Type: " + type + "\r\nContent-Length: " + body.length + "\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
        out.write(body);
        out.flush();
    }

    @Override
    public void close() throws IOException {
        server.close();
        workers.shutdownNow();
    }
}
