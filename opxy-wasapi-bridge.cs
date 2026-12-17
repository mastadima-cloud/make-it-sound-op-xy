using System;
using System.Globalization;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using Microsoft.Win32;

[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface OpxyIMMDeviceEnumerator
{
    [PreserveSig] int EnumAudioEndpoints(int flow, int mask, out OpxyIMMDeviceCollection devices);
    [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out OpxyIMMDevice device);
    [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out OpxyIMMDevice device);
    [PreserveSig] int RegisterEndpointNotificationCallback(IntPtr callback);
    [PreserveSig] int UnregisterEndpointNotificationCallback(IntPtr callback);
}

[ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-C0A3B5D9A5E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface OpxyIMMDeviceCollection
{
    [PreserveSig] int GetCount(out uint count);
    [PreserveSig] int Item(uint index, out OpxyIMMDevice device);
}

[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface OpxyIMMDevice
{
    [PreserveSig] int Activate(ref Guid iid, int clsctx, IntPtr parameters, [MarshalAs(UnmanagedType.IUnknown)] out object instance);
    [PreserveSig] int OpenPropertyStore(int access, out IntPtr store);
    [PreserveSig] int GetId(out IntPtr id);
    [PreserveSig] int GetState(out int state);
}

[ComImport, Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface OpxyIAudioClient
{
    [PreserveSig] int Initialize(int mode, int flags, long duration, long periodicity, IntPtr format, IntPtr session);
    [PreserveSig] int GetBufferSize(out uint frames);
    [PreserveSig] int GetStreamLatency(out long latency);
    [PreserveSig] int GetCurrentPadding(out uint frames);
    [PreserveSig] int IsFormatSupported(int mode, IntPtr format, out IntPtr closest);
    [PreserveSig] int GetMixFormat(out IntPtr format);
    [PreserveSig] int GetDevicePeriod(out long defaultPeriod, out long minimumPeriod);
    [PreserveSig] int Start();
    [PreserveSig] int Stop();
    [PreserveSig] int Reset();
    [PreserveSig] int SetEventHandle(IntPtr handle);
    [PreserveSig] int GetService(ref Guid iid, [MarshalAs(UnmanagedType.IUnknown)] out object service);
}

[ComImport, Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface OpxyIAudioCaptureClient
{
    [PreserveSig] int GetBuffer(out IntPtr data, out uint frames, out uint flags, out ulong devicePosition, out ulong qpcPosition);
    [PreserveSig] int ReleaseBuffer(uint frames);
    [PreserveSig] int GetNextPacketSize(out uint frames);
}

[StructLayout(LayoutKind.Sequential, Pack = 2)]
internal struct OpxyWaveFormat
{
    public ushort FormatTag;
    public ushort Channels;
    public uint SampleRate;
    public uint AverageBytesPerSecond;
    public ushort BlockAlign;
    public ushort BitsPerSample;
    public ushort ExtraSize;
}

public sealed class OpxyWasapiBridge : IDisposable
{
    private readonly WasapiCapture capture;
    private readonly HttpListener listener;
    private volatile bool running;

    public OpxyWasapiBridge(int port)
    {
        capture = new WasapiCapture();
        capture.Start();
        if (!capture.WaitUntilReady(5000) || !String.IsNullOrEmpty(capture.Error))
        {
            string detail = capture.Error;
            capture.Dispose();
            throw new InvalidOperationException(detail ?? "Timed out opening the Windows audio input.");
        }

        listener = new HttpListener();
        listener.Prefixes.Add("http://127.0.0.1:" + port.ToString(CultureInfo.InvariantCulture) + "/");
        listener.Start();
    }

    public string EndpointId { get { return capture.EndpointId; } }

    public void Run()
    {
        running = true;
        Console.WriteLine("OP-XY WASAPI bridge ready: {0} channels, {1} Hz, {2}-bit",
            capture.Channels, capture.SampleRate, capture.BitsPerSample);
        Console.WriteLine("Local endpoint: http://127.0.0.1:47831/");
        Console.WriteLine("Press Ctrl+C to stop.");

        while (running)
        {
            HttpListenerContext context;
            try
            {
                context = listener.GetContext();
            }
            catch (HttpListenerException)
            {
                if (!running) break;
                throw;
            }

            try
            {
                HandleRequest(context);
            }
            catch (Exception exception)
            {
                try
                {
                    WriteJson(context.Response, 500, "{\"error\":\"" + Escape(exception.Message) + "\"}", context.Request.Headers["Origin"]);
                }
                catch { }
            }
        }
    }

    private void HandleRequest(HttpListenerContext context)
    {
        string origin = context.Request.Headers["Origin"];
        if (!IsAllowedOrigin(origin))
        {
            context.Response.StatusCode = 403;
            context.Response.Close();
            return;
        }

        AddCorsHeaders(context.Response, origin);
        if (context.Request.HttpMethod == "OPTIONS")
        {
            context.Response.StatusCode = 204;
            context.Response.Close();
            return;
        }

        if (context.Request.HttpMethod != "GET")
        {
            WriteJson(context.Response, 405, "{\"error\":\"Only GET is supported.\"}", origin);
            return;
        }

        string path = context.Request.Url.AbsolutePath;
        if (path == "/status")
        {
            WriteJson(context.Response, 200, capture.StatusJson(), origin);
            return;
        }

        if (path == "/snapshot")
        {
            WriteJson(context.Response, 200, capture.SnapshotJson(), origin);
            return;
        }

        if (path == "/shutdown")
        {
            WriteJson(context.Response, 200, "{\"stopping\":true}", origin);
            running = false;
            listener.Stop();
            return;
        }

        WriteJson(context.Response, 404, "{\"error\":\"Unknown endpoint.\"}", origin);
    }

    private static bool IsAllowedOrigin(string origin)
    {
        if (String.IsNullOrEmpty(origin)) return true;
        Uri uri;
        if (!Uri.TryCreate(origin, UriKind.Absolute, out uri)) return false;
        return (uri.Scheme == "http" || uri.Scheme == "https") &&
            (uri.Host == "127.0.0.1" || uri.Host == "localhost" || uri.Host == "::1");
    }

    private static void AddCorsHeaders(HttpListenerResponse response, string origin)
    {
        if (!String.IsNullOrEmpty(origin))
        {
            response.Headers["Access-Control-Allow-Origin"] = origin;
            response.Headers["Vary"] = "Origin";
        }
        response.Headers["Access-Control-Allow-Methods"] = "GET, OPTIONS";
        response.Headers["Access-Control-Allow-Headers"] = "Content-Type";
        response.Headers["Access-Control-Allow-Private-Network"] = "true";
        response.Headers["Cache-Control"] = "no-store";
    }

    private static void WriteJson(HttpListenerResponse response, int statusCode, string json, string origin)
    {
        AddCorsHeaders(response, origin);
        response.StatusCode = statusCode;
        response.ContentType = "application/json; charset=utf-8";
        byte[] bytes = Encoding.UTF8.GetBytes(json);
        response.ContentLength64 = bytes.Length;
        response.OutputStream.Write(bytes, 0, bytes.Length);
        response.Close();
    }

    private static string Escape(string value)
    {
        return (value ?? "").Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", " ").Replace("\n", " ");
    }

    public void Dispose()
    {
        running = false;
        try { listener.Stop(); } catch { }
        listener.Close();
        capture.Dispose();
    }

    private sealed class WasapiCapture : IDisposable
    {
        private const int FftSize = 2048;
        private const int SpectrumBandCount = 24;
        private readonly object snapshotLock = new object();
        private readonly ManualResetEvent ready = new ManualResetEvent(false);
        private readonly float[][] ring = new float[8][];
        private readonly AudioChannelFeature[] features = new AudioChannelFeature[8];
        private Thread thread;
        private volatile bool stopRequested;
        private string error;
        private string endpointId = "";
        private int channels;
        private int sampleRate;
        private int bitsPerSample;
        private int ringWrite;
        private int framesSinceAnalysis;
        private long totalFrames;

        public WasapiCapture()
        {
            for (int i = 0; i < ring.Length; i++)
            {
                ring[i] = new float[FftSize];
                features[i] = new AudioChannelFeature { Spectrum = new double[SpectrumBandCount] };
            }
        }

        public string Error { get { return error; } }
        public string EndpointId { get { return endpointId; } }
        public int Channels { get { return channels; } }
        public int SampleRate { get { return sampleRate; } }
        public int BitsPerSample { get { return bitsPerSample; } }

        public void Start()
        {
            thread = new Thread(CaptureLoop);
            thread.IsBackground = true;
            thread.Name = "OP-XY WASAPI capture";
            thread.SetApartmentState(ApartmentState.MTA);
            thread.Start();
        }

        public bool WaitUntilReady(int timeoutMilliseconds)
        {
            return ready.WaitOne(timeoutMilliseconds);
        }

        private void CaptureLoop()
        {
            bool comInitialized = false;
            OpxyIAudioClient client = null;
            IntPtr format = IntPtr.Zero;
            try
            {
                int comResult = CoInitializeEx(IntPtr.Zero, 0);
                if (comResult < 0 && comResult != unchecked((int)0x80010106))
                    Marshal.ThrowExceptionForHR(comResult);
                comInitialized = comResult >= 0;

                Type enumeratorType = Type.GetTypeFromCLSID(new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E"));
                OpxyIMMDeviceEnumerator enumerator = (OpxyIMMDeviceEnumerator)Activator.CreateInstance(enumeratorType);
                OpxyIMMDevice device;
                int result = enumerator.GetDefaultAudioEndpoint(1, 0, out device);
                Marshal.ThrowExceptionForHR(result);

                IntPtr idPointer;
                result = device.GetId(out idPointer);
                Marshal.ThrowExceptionForHR(result);
                endpointId = Marshal.PtrToStringUni(idPointer);
                Marshal.FreeCoTaskMem(idPointer);
                Match match = System.Text.RegularExpressions.Regex.Match(endpointId, @"\.\{([0-9a-fA-F-]{36})\}$");
                if (!match.Success)
                    throw new InvalidOperationException("Could not identify the Windows default recording device.");
                string propertiesPath = @"SOFTWARE\Microsoft\Windows\CurrentVersion\MMDevices\Audio\Capture\{" + match.Groups[1].Value + @"}\Properties";
                string productName = null;
                using (RegistryKey properties = Registry.LocalMachine.OpenSubKey(propertiesPath))
                {
                    if (properties != null)
                        productName = properties.GetValue("{b3f8fa53-0004-438e-9003-51a46e139bfc},6") as string;
                }
                if (productName != "OP-XY")
                    throw new InvalidOperationException("Windows default recording device is '" + (productName ?? "unknown") + "', not OP-XY. Set OP-XY as the Windows default recording device.");

                object clientObject;
                Guid audioClientIid = new Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2");
                result = device.Activate(ref audioClientIid, 23, IntPtr.Zero, out clientObject);
                Marshal.ThrowExceptionForHR(result);
                client = (OpxyIAudioClient)clientObject;

                result = client.GetMixFormat(out format);
                Marshal.ThrowExceptionForHR(result);
                OpxyWaveFormat wave = (OpxyWaveFormat)Marshal.PtrToStructure(format, typeof(OpxyWaveFormat));
                channels = wave.Channels;
                sampleRate = (int)wave.SampleRate;
                bitsPerSample = wave.BitsPerSample;
                int subFormat = wave.FormatTag == 0xfffe && wave.ExtraSize >= 22
                    ? Marshal.ReadInt32(format, 24)
                    : wave.FormatTag;

                if (channels != 8)
                    throw new InvalidOperationException("Windows default capture input reports " + channels + " channels; set OP-XY as the Windows default recording device and select its 8-channel format.");
                if (subFormat != 3 || bitsPerSample != 32)
                    throw new InvalidOperationException("Unsupported WASAPI format. Expected 8-channel 32-bit float PCM; received subtype 0x" + subFormat.ToString("X8") + ", " + bitsPerSample + "-bit.");

                result = client.Initialize(0, 0, 10000000, 0, format, IntPtr.Zero);
                Marshal.ThrowExceptionForHR(result);

                object captureObject;
                Guid captureIid = new Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317");
                result = client.GetService(ref captureIid, out captureObject);
                Marshal.ThrowExceptionForHR(result);
                OpxyIAudioCaptureClient captureClient = (OpxyIAudioCaptureClient)captureObject;

                result = client.Start();
                Marshal.ThrowExceptionForHR(result);
                ready.Set();

                while (!stopRequested)
                {
                    uint packetFrames;
                    result = captureClient.GetNextPacketSize(out packetFrames);
                    Marshal.ThrowExceptionForHR(result);
                    while (packetFrames > 0 && !stopRequested)
                    {
                        IntPtr data;
                        uint frames;
                        uint flags;
                        ulong devicePosition;
                        ulong qpcPosition;
                        result = captureClient.GetBuffer(out data, out frames, out flags, out devicePosition, out qpcPosition);
                        Marshal.ThrowExceptionForHR(result);
                        try
                        {
                            if ((flags & 2) == 0 && data != IntPtr.Zero)
                                ProcessPacket(data, frames);
                            else
                                ProcessSilence(frames);
                        }
                        finally
                        {
                            result = captureClient.ReleaseBuffer(frames);
                            Marshal.ThrowExceptionForHR(result);
                        }
                        result = captureClient.GetNextPacketSize(out packetFrames);
                        Marshal.ThrowExceptionForHR(result);
                    }
                    Thread.Sleep(5);
                }

                client.Stop();
            }
            catch (Exception exception)
            {
                error = exception.Message;
                ready.Set();
            }
            finally
            {
                if (format != IntPtr.Zero) Marshal.FreeCoTaskMem(format);
                if (client != null) Marshal.ReleaseComObject(client);
                if (comInitialized) CoUninitialize();
            }
        }

        private void ProcessPacket(IntPtr data, uint frames)
        {
            for (int frame = 0; frame < frames; frame++)
            {
                for (int channel = 0; channel < 8; channel++)
                {
                    int offset = (frame * 8 + channel) * 4;
                    ring[channel][ringWrite] = BitConverter.ToSingle(BitConverter.GetBytes(Marshal.ReadInt32(data, offset)), 0);
                }
                ringWrite = (ringWrite + 1) & (FftSize - 1);
            }
            ProcessFrames(frames);
        }

        private void ProcessSilence(uint frames)
        {
            for (int frame = 0; frame < frames; frame++)
            {
                for (int channel = 0; channel < 8; channel++) ring[channel][ringWrite] = 0;
                ringWrite = (ringWrite + 1) & (FftSize - 1);
            }
            ProcessFrames(frames);
        }

        private void ProcessFrames(uint frames)
        {
            totalFrames += frames;
            framesSinceAnalysis += (int)frames;
            if (totalFrames >= FftSize && framesSinceAnalysis >= 1024)
            {
                framesSinceAnalysis = 0;
                var next = new AudioChannelFeature[8];
                for (int channel = 0; channel < 8; channel++)
                    next[channel] = AnalyzeChannel(ring[channel], ringWrite, sampleRate);
                lock (snapshotLock)
                {
                    Array.Copy(next, features, features.Length);
                }
            }
        }

        private static AudioChannelFeature AnalyzeChannel(float[] source, int writeIndex, int rate)
        {
            double[] real = new double[FftSize];
            double[] imaginary = new double[FftSize];
            double squareSum = 0;
            for (int i = 0; i < FftSize; i++)
            {
                double sample = source[(writeIndex + i) & (FftSize - 1)];
                squareSum += sample * sample;
                double window = 0.5 - 0.5 * Math.Cos(2 * Math.PI * i / (FftSize - 1));
                real[i] = sample * window;
            }

            for (int i = 1, j = 0; i < FftSize; i++)
            {
                int bit = FftSize >> 1;
                for (; (j & bit) != 0; bit >>= 1) j ^= bit;
                j ^= bit;
                if (i < j)
                {
                    double temp = real[i]; real[i] = real[j]; real[j] = temp;
                    temp = imaginary[i]; imaginary[i] = imaginary[j]; imaginary[j] = temp;
                }
            }

            for (int length = 2; length <= FftSize; length <<= 1)
            {
                double angle = -2 * Math.PI / length;
                double stepReal = Math.Cos(angle);
                double stepImaginary = Math.Sin(angle);
                for (int start = 0; start < FftSize; start += length)
                {
                    double twiddleReal = 1;
                    double twiddleImaginary = 0;
                    int half = length >> 1;
                    for (int offset = 0; offset < half; offset++)
                    {
                        int even = start + offset;
                        int odd = even + half;
                        double oddReal = real[odd] * twiddleReal - imaginary[odd] * twiddleImaginary;
                        double oddImaginary = real[odd] * twiddleImaginary + imaginary[odd] * twiddleReal;
                        real[odd] = real[even] - oddReal;
                        imaginary[odd] = imaginary[even] - oddImaginary;
                        real[even] += oddReal;
                        imaginary[even] += oddImaginary;
                        double nextReal = twiddleReal * stepReal - twiddleImaginary * stepImaginary;
                        twiddleImaginary = twiddleReal * stepImaginary + twiddleImaginary * stepReal;
                        twiddleReal = nextReal;
                    }
                }
            }

            double total = 0;
            double weighted = 0;
            double low = 0;
            double mid = 0;
            double high = 0;
            double[] spectrum = new double[SpectrumBandCount];
            const double minFrequency = 40;
            const double maxFrequency = 16000;
            double logFrequencyRange = Math.Log(maxFrequency / minFrequency);
            for (int bin = 1; bin < FftSize / 2; bin++)
            {
                double magnitude = Math.Sqrt(real[bin] * real[bin] + imaginary[bin] * imaginary[bin]);
                double frequency = (double)bin * rate / FftSize;
                total += magnitude;
                weighted += magnitude * frequency;
                if (frequency < 250) low += magnitude;
                else if (frequency < 2500) mid += magnitude;
                else high += magnitude;
                if (frequency >= minFrequency && frequency <= maxFrequency)
                {
                    int band = Math.Min(
                        SpectrumBandCount - 1,
                        (int)Math.Floor(Math.Log(frequency / minFrequency) / logFrequencyRange * SpectrumBandCount));
                    spectrum[band] += magnitude;
                }
            }
            double normalizer = total > 0 ? 1 / total : 0;
            for (int band = 0; band < spectrum.Length; band++) spectrum[band] *= normalizer;
            return new AudioChannelFeature
            {
                Rms = Math.Sqrt(squareSum / FftSize),
                CentroidHz = total > 0 ? weighted / total : 0,
                Low = low * normalizer,
                Mid = mid * normalizer,
                High = high * normalizer,
                Spectrum = spectrum
            };
        }

        public string StatusJson()
        {
            return "{\"ready\":" + (String.IsNullOrEmpty(error) ? "true" : "false") +
                ",\"inputChannels\":" + channels.ToString(CultureInfo.InvariantCulture) +
                ",\"sampleRate\":" + sampleRate.ToString(CultureInfo.InvariantCulture) +
                ",\"sampleSize\":" + bitsPerSample.ToString(CultureInfo.InvariantCulture) +
                ",\"source\":\"Windows WASAPI default capture\"" +
                (String.IsNullOrEmpty(error) ? "" : ",\"error\":\"" + Escape(error) + "\"") + "}";
        }

        public string SnapshotJson()
        {
            if (!String.IsNullOrEmpty(error))
                return "{\"error\":\"" + Escape(error) + "\"}";

            AudioChannelFeature[] copy = new AudioChannelFeature[8];
            lock (snapshotLock) Array.Copy(features, copy, copy.Length);
            StringBuilder json = new StringBuilder("{\"inputChannels\":8,\"channels\":[");
            for (int i = 0; i < copy.Length; i++)
            {
                if (i > 0) json.Append(',');
                json.Append("{\"rms\":").Append(Number(copy[i].Rms))
                    .Append(",\"centroidHz\":").Append(Number(copy[i].CentroidHz))
                    .Append(",\"low\":").Append(Number(copy[i].Low))
                    .Append(",\"mid\":").Append(Number(copy[i].Mid))
                    .Append(",\"high\":").Append(Number(copy[i].High))
                    .Append(",\"spectrum\":[");
                double[] spectrum = copy[i].Spectrum ?? new double[SpectrumBandCount];
                for (int band = 0; band < spectrum.Length; band++)
                {
                    if (band > 0) json.Append(',');
                    json.Append(Number(spectrum[band]));
                }
                json.Append("]}");
            }
            return json.Append("]}").ToString();
        }

        private static string Number(double value)
        {
            return value.ToString("R", CultureInfo.InvariantCulture);
        }

        private static string Escape(string value)
        {
            return (value ?? "").Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", " ").Replace("\n", " ");
        }

        public void Dispose()
        {
            stopRequested = true;
            if (thread != null && thread.IsAlive) thread.Join(3000);
            ready.Dispose();
        }

        [DllImport("ole32.dll")]
        private static extern int CoInitializeEx(IntPtr reserved, uint coInit);

        [DllImport("ole32.dll")]
        private static extern void CoUninitialize();
    }

    private sealed class AudioChannelFeature
    {
        public double Rms;
        public double CentroidHz;
        public double Low;
        public double Mid;
        public double High;
        public double[] Spectrum;
    }
}
