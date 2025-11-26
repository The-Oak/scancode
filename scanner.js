// Updated scanner.js — fixed for Chrome autofocus / resolution issues
// Original uploaded file: /mnt/data/scanner.js

class AdvancedBarcodeScanner {
    constructor() {
        this.video = document.getElementById('video');
        this.resultDiv = document.getElementById('result');
        this.debugDiv = document.getElementById('debug');
        this.torchButton = document.getElementById('torchButton');
        
        this.isScanning = false;
        this.stream = null;
        this.currentFacingMode = 'environment';
        this.torchEnabled = false;
        this.lastResult = '';
        this.scanAttempts = 0;
        this.successfulScans = 0;
        
        // reuse single canvases instead of creating each time
        this.canvas = document.createElement('canvas');
        this.ctx = this.canvas.getContext('2d');
        this.tempCanvas = document.createElement('canvas');
        this.tempCtx = this.tempCanvas.getContext('2d');

        this.initializeControls();
        this.setupQuagga();
    }
    
    initializeControls() {
        document.getElementById('startButton').addEventListener('click', () => this.start());
        document.getElementById('stopButton').addEventListener('click', () => this.stop());
        document.getElementById('switchCamera').addEventListener('click', () => this.switchCamera());
        this.torchButton.addEventListener('click', () => this.toggleTorch());
    }
    
    async start() {
        if (this.isScanning) return;
        
        try {
            this.updateStatus('Запуск камеры...', 'info');
            
            // Останавливаем предыдущий поток
            if (this.stream) {
                this.stream.getTracks().forEach(track => track.stop());
            }

            // Жёсткие запросы для Chrome — просим HD и environment
            const constraints = {
                audio: false,
                video: {
                    facingMode: { ideal: this.currentFacingMode },
                    width: { ideal: 1920 },
                    height: { ideal: 1080 },
                    frameRate: { ideal: 30 }
                }
            };

            const stream = await navigator.mediaDevices.getUserMedia(constraints);
            this.stream = stream;
            this.video.srcObject = stream;
            this.video.setAttribute('playsinline', '');

            // После старта — попробуем улучшить фокус (Chrome требует applyConstraints)
            const track = stream.getVideoTracks()[0];
            if (track && track.getCapabilities && track.applyConstraints) {
                const caps = track.getCapabilities();

                const advanced = [];

                // continuous focus
                if (caps.focusMode && caps.focusMode.includes('continuous')) {
                    advanced.push({ focusMode: 'continuous' });
                }

                // лёгкий zoom помогает навести резкость и "увеличить" поле
                if (caps.zoom) {
                    const z = caps.zoom.max ? Math.min(caps.zoom.max, (caps.zoom.max * 0.7)) : undefined;
                    if (z) advanced.push({ zoom: z });
                }

                // Если поддерживается exposureMode / whiteBalance можно добавить также
                if (caps.exposureMode && caps.exposureMode.includes('continuous')) {
                    advanced.push({ exposureMode: 'continuous' });
                }

                if (advanced.length) {
                    try {
                        await track.applyConstraints({ advanced });
                        console.log('Applied advanced constraints:', advanced);
                    } catch (e) {
                        console.warn('applyConstraints failed:', e);
                    }
                }
            }

            // Ждем загрузки видео
            await new Promise((resolve) => {
                this.video.onloadedmetadata = () => {
                    this.video.play().then(resolve).catch(resolve);
                };
            });
            
            this.isScanning = true;
            this.updateUI();
            this.updateStatus('Камера запущена. Сканирую...', 'info');
            
            // Подгоняем canvas под реальные размеры видео
            this.canvas.width = this.video.videoWidth;
            this.canvas.height = this.video.videoHeight;
            this.tempCanvas.width = this.video.videoWidth;
            this.tempCanvas.height = this.video.videoHeight;

            // Запускаем сканирование
            this.startScanning();

        } catch (error) {
            console.error('Ошибка запуска камеры:', error);
            this.updateStatus(`Ошибка: ${error.message}`, 'error');
        }
    }
    
    stop() {
        this.isScanning = false;
        
        if (this.stream) {
            this.stream.getTracks().forEach(track => track.stop());
            this.stream = null;
        }
        
        this.video.srcObject = null;
        this.updateUI();
        this.updateStatus('Сканирование остановлено', 'error');
        if (this.scanInterval) clearInterval(this.scanInterval);
    }
    
    async switchCamera() {
        this.currentFacingMode = this.currentFacingMode === 'environment' ? 'user' : 'environment';
        this.updateStatus(`Переключение на ${this.currentFacingMode === 'environment' ? 'заднюю' : 'фронтальную'} камеру`, 'info');
        
        if (this.isScanning) {
            this.stop();
            setTimeout(() => this.start(), 500);
        }
    }
    
    async toggleTorch() {
        if (!this.stream) return;
        
        const track = this.stream.getVideoTracks()[0];
        if (!track || !track.getCapabilities) return;
        
        const capabilities = track.getCapabilities();
        if (!capabilities.torch) {
            this.updateStatus('Фонарь не поддерживается', 'error');
            return;
        }
        
        try {
            await track.applyConstraints({ advanced: [{ torch: !this.torchEnabled }] });
            this.torchEnabled = !this.torchEnabled;
            this.torchButton.style.background = this.torchEnabled ? 
                'rgba(255,255,255,0.8)' : 'rgba(255,255,255,0.2)';
        } catch (error) {
            console.error('Ошибка переключения фонаря:', error);
        }
    }
    
    setupQuagga() {
        // Quagga будет инициализирована динамически при старте,
        // но основной поток мы контролируем вручную для возможности applyConstraints
        Quagga.onDetected((data) => {
            if (data && data.codeResult && data.codeResult.code) {
                this.handleResult(data.codeResult.code, data.codeResult.format);
            }
        });
    }
    
    startScanning() {
        // Используем более редкий интервал и reuse canvas. 200ms -> ~5 FPS.
        const intervalMs = 200;
        this.scanInterval = setInterval(() => {
            if (!this.isScanning) return;
            this.scanFrame();
        }, intervalMs);
    }
    
    async scanFrame() {
        if (!this.isScanning || this.video.videoWidth === 0) return;
        this.scanAttempts++;

        try {
            // Рисуем текущий кадр в canvas
            this.ctx.drawImage(this.video, 0, 0, this.canvas.width, this.canvas.height);

            // Копируем в temp (если потребуется дополнительная обработка)
            this.tempCtx.drawImage(this.canvas, 0, 0);

            // Вместо toDataURL используем toBlob + createObjectURL (async, не блокирует main-thread долгим base64)
            await new Promise((resolve) => {
                this.tempCanvas.toBlob(async (blob) => {
                    if (!blob) return resolve();
                    const url = URL.createObjectURL(blob);

                    // Запускаем декодер Quagga на изображении
                    Quagga.decodeSingle({
                        src: url,
                        numOfWorkers: 1,
                        decoder: {
                            readers: [
                                'ean_reader', 'ean_8_reader', 'code_128_reader', 'code_39_reader', 'upc_reader', 'upc_e_reader'
                            ]
                        },
                        locate: true
                    }, (result) => {
                        if (result && result.codeResult) {
                            this.handleResult(result.codeResult.code, result.codeResult.format);
                        }
                        URL.revokeObjectURL(url);
                        resolve();
                    });
                }, 'image/jpeg', 0.8); // jpeg с качеством 0.8 — компромисс скорость/качество
            });

            // Периодически делать предобработку
            if (this.scanAttempts % 3 === 0) {
                const imageData = this.ctx.getImageData(0, 0, this.canvas.width, this.canvas.height);
                const processed = this.preprocessImage(imageData);
                this.tempCanvas.width = processed.width;
                this.tempCanvas.height = processed.height;
                this.tempCtx.putImageData(processed, 0, 0);

                await new Promise((resolve) => {
                    this.tempCanvas.toBlob((blob) => {
                        if (!blob) return resolve();
                        const url = URL.createObjectURL(blob);
                        Quagga.decodeSingle({
                            src: url,
                            numOfWorkers: 1,
                            decoder: { readers: ['ean_reader', 'code_128_reader'] },
                            locate: true
                        }, (result) => {
                            if (result && result.codeResult) {
                                this.handleResult(result.codeResult.code, result.codeResult.format);
                            }
                            URL.revokeObjectURL(url);
                            resolve();
                        });
                    }, 'image/jpeg', 0.9);
                });
            }

            this.updateDebugInfo();

        } catch (error) {
            console.error('Ошибка сканирования:', error);
        }
    }
    
    async tryMultipleScanStrategies() {
        // legacy: not used currently
    }
    
    preprocessImage(imageData) {
        const data = imageData.data;
        const width = imageData.width;
        const height = imageData.height;
        
        // Используем тот же grayscale + контраст, но без аллокации новых массивов часто
        const newImageData = new ImageData(width, height);
        const newData = newImageData.data;
        
        const contrast = 1.5;
        for (let i = 0; i < data.length; i += 4) {
            const r = data[i];
            const g = data[i + 1];
            const b = data[i + 2];
            const gray = 0.299 * r + 0.587 * g + 0.114 * b;
            const adjusted = ((gray - 128) * contrast) + 128;
            const final = Math.max(0, Math.min(255, adjusted));
            newData[i] = final;
            newData[i + 1] = final;
            newData[i + 2] = final;
            newData[i + 3] = 255;
        }
        return newImageData;
    }
    
    handleResult(code, format) {
        if (!code || code === this.lastResult) return;
        
        if (!this.validateBarcode(code, format)) return;
        
        this.lastResult = code;
        this.successfulScans++;
        this.provideFeedback();
        this.updateStatus(`Найден: ${code} (${format})`, 'success');
        console.log(`Отсканирован: ${code}, формат: ${format}`);
    }
    
    validateBarcode(code, format) {
        if (!code || code.length < 6) return false;
        switch (format) {
            case 'ean_13':
                return this.validateEAN13(code);
            case 'code_128':
                return /^[\x20-\x7E]+$/.test(code);
            case 'ean_8':
                return code.length === 8 && /^\d+$/.test(code);
            default:
                return code.length >= 6;
        }
    }
    
    validateEAN13(code) {
        if (!/^\d{13}$/.test(code)) return false;
        const digits = code.split('').map(Number);
        let sum = 0;
        for (let i = 0; i < 12; i++) {
            sum += digits[i] * (i % 2 === 0 ? 1 : 3);
        }
        const checksum = (10 - (sum % 10)) % 10;
        return checksum === digits[12];
    }
    
    provideFeedback() {
        if (navigator.vibrate) {
            navigator.vibrate(200);
        }
        this.flashScreen();
    }
    
    flashScreen() {
        const flash = document.createElement('div');
        flash.style.position = 'fixed';
        flash.style.top = '0';
        flash.style.left = '0';
        flash.style.width = '100%';
        flash.style.height = '100%';
        flash.style.background = 'rgba(0, 255, 0, 0.3)';
        flash.style.zIndex = '1000';
        flash.style.pointerEvents = 'none';
        document.body.appendChild(flash);
        setTimeout(() => {
            document.body.removeChild(flash);
        }, 300);
    }
    
    updateStatus(message, type = 'info') {
        this.resultDiv.textContent = message;
        this.resultDiv.className = `result ${type}`;
    }
    
    updateDebugInfo() {
        const info = `Попытки: ${this.scanAttempts}\nУспешно: ${this.successfulScans}\nКамера: ${this.currentFacingMode}\nФонарь: ${this.torchEnabled ? 'ВКЛ' : 'ВЫКЛ'}\nFPS: ${this.getCurrentFPS()}`;
        this.debugDiv.textContent = info;
    }
    
    getCurrentFPS() {
        if (!this.lastFrameTime) {
            this.lastFrameTime = performance.now();
            this.frameCount = 0;
            return 0;
        }
        this.frameCount++;
        const currentTime = performance.now();
        if (currentTime - this.lastFrameTime >= 1000) {
            const fps = Math.round((this.frameCount * 1000) / (currentTime - this.lastFrameTime));
            this.lastFrameTime = currentTime;
            this.frameCount = 0;
            return fps;
        }
        return '...';
    }
    
    updateUI() {
        document.getElementById('startButton').disabled = this.isScanning;
        document.getElementById('stopButton').disabled = !this.isScanning;
    }
}

// Инициализация при загрузке
let scanner;

document.addEventListener('DOMContentLoaded', async () => {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        alert('Ваш браузер не поддерживает доступ к камере');
        return;
    }
    
    scanner = new AdvancedBarcodeScanner();
    setTimeout(() => scanner.start(), 1000);
});

window.addEventListener('beforeunload', () => {
    if (scanner) scanner.stop();
});
