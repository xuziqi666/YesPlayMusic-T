//! Stereo DSP for the 48 kHz floating-point mixer. The band order and filter
//! types match `src/utils/audioEngine.js` so presets work on both backends.

use std::f64::consts::{SQRT_2, TAU};

const RATE: f64 = 48_000.0;
const HZ: [u32; 10] = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

#[derive(Default)]
struct Biquad {
    b: [f64; 3],
    a: [f64; 2],
    history: [[f64; 2]; 2],
}

impl Biquad {
    // Audio EQ Cookbook coefficients, with Web Audio's unit shelf slope.
    // Double precision avoids cancellation at the two lowest frequencies.
    fn configure(&mut self, frequency: u32, gain: f32) {
        let amplitude = 10_f64.powf(f64::from(gain) / 40.0);
        let (sin, cos) = (TAU * f64::from(frequency) / RATE).sin_cos();
        let (b, a) = if frequency == HZ[0] || frequency == HZ[9] {
            let sign = if frequency == HZ[0] { -1.0 } else { 1.0 };
            let plus = amplitude + 1.0;
            let minus = amplitude - 1.0;
            let beta = SQRT_2 * amplitude.sqrt() * sin;
            let numerator = plus + sign * minus * cos;
            let denominator = plus - sign * minus * cos;
            (
                [
                    amplitude * (numerator + beta),
                    -2.0 * amplitude * (sign * minus + plus * cos),
                    amplitude * (numerator - beta),
                ],
                [
                    denominator + beta,
                    2.0 * (sign * minus - plus * cos),
                    denominator - beta,
                ],
            )
        } else {
            let alpha = sin / (2.0 * 1.4);
            (
                [1.0 + alpha * amplitude, -2.0 * cos, 1.0 - alpha * amplitude],
                [1.0 + alpha / amplitude, -2.0 * cos, 1.0 - alpha / amplitude],
            )
        };
        self.b = b.map(|value| value / a[0]);
        self.a = [a[1] / a[0], a[2] / a[0]];
    }

    #[inline]
    fn filter(&mut self, frame: &mut [f64; 2]) {
        for (input, state) in frame.iter_mut().zip(&mut self.history) {
            let output = self.b[0] * *input + state[0];
            state[0] = self.b[1] * *input - self.a[0] * output + state[1];
            state[1] = self.b[2] * *input - self.a[1] * output;
            *input = output;
        }
    }
}

#[derive(Default)]
pub(super) struct Equalizer {
    gains: [f32; 10],
    filters: [Biquad; 10],
    reduction: f64,
}

impl Equalizer {
    pub(super) fn process(&mut self, samples: &mut [f32], gains: [f32; 10]) {
        let gains = gains.map(|db| {
            if db.is_finite() {
                db.clamp(-12.0, 12.0)
            } else {
                0.0
            }
        });
        if gains != self.gains {
            for (i, filter) in self.filters.iter_mut().enumerate() {
                if gains[i] == self.gains[i] {
                    continue;
                }
                if gains[i] == 0.0 {
                    *filter = Biquad::default();
                } else {
                    filter.configure(HZ[i], gains[i]);
                }
            }
            self.gains = gains;
        }
        if gains == [0.0; 10] {
            self.reduction = 0.0;
            // ReplayGain and overlapping tracks may still exceed full scale.
            // Keep ordinary PCM bit-exact, including the stereo balance.
            for pair in samples.chunks_exact_mut(2) {
                if !pair[0].is_finite() {
                    pair[0] = 0.0;
                }
                if !pair[1].is_finite() {
                    pair[1] = 0.0;
                }
                let peak = pair[0].abs().max(pair[1].abs());
                if peak > 1.0 {
                    pair[0] /= peak;
                    pair[1] /= peak;
                }
            }
            return;
        }

        for pair in samples.chunks_exact_mut(2) {
            let mut frame =
                [pair[0], pair[1]].map(|s| if s.is_finite() { f64::from(s) } else { 0.0 });
            for (filter, gain) in self.filters.iter_mut().zip(&self.gains) {
                if *gain != 0.0 {
                    filter.filter(&mut frame);
                }
            }
            let peak = frame[0].abs().max(frame[1].abs());
            let scale = self.limiter(peak);
            pair[0] = (frame[0] * scale) as f32;
            pair[1] = (frame[1] * scale) as f32;
        }
    }

    // Stereo-linked soft knee (-1.5 dB, 6 dB wide, 12:1), 3 ms attack and
    // 120 ms release. Bound peaks during attack without adding lookahead delay.
    fn limiter(&mut self, peak: f64) -> f64 {
        let target = if peak <= 0.5956621435290105 {
            // -4.5 dB
            0.0
        } else {
            let over = 20.0 * peak.log10() + 1.5;
            let knee = if over < 3.0 {
                (over + 3.0).powi(2) / 12.0
            } else {
                over
            };
            1.0 - 10_f64.powf(-knee * (11.0 / 12.0) / 20.0)
        };
        let seconds = if target > self.reduction { 0.003 } else { 0.12 };
        let rate = 1.0 / (1.0 + seconds * RATE);
        self.reduction += (target - self.reduction) * rate;
        if peak > 1.0 {
            self.reduction = self.reduction.max(1.0 - 1.0 / peak);
        }
        1.0 - self.reduction
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flat_curve_is_bit_exact_and_clears_history() {
        let mut eq = Equalizer::default();
        let original = [1.0, -1.0, 0.0, 0.75, -0.8, 0.002];
        let mut samples = original;
        eq.process(&mut samples, [12.0; 10]);
        samples = original;
        eq.process(&mut samples, [0.0; 10]);
        assert_eq!(samples, original);
        let mut silence = [0.0; 16];
        eq.process(&mut silence, [12.0; 10]);
        assert_eq!(silence, [0.0; 16]);
    }

    #[test]
    fn flat_curve_bounds_overflow_without_compressing_normal_samples() {
        let mut signal = [-2.0, 0.5, 1.0, -0.99, f32::NAN, 0.2];
        Equalizer::default().process(&mut signal, [0.0; 10]);
        assert_eq!(signal, [-1.0, 0.25, 1.0, -0.99, 0.0, 0.2]);
    }

    #[test]
    fn independent_channels_match_band_gain_at_center() {
        for (index, hz) in HZ.into_iter().enumerate() {
            for gain in [-6.0, 6.0] {
                let mut gains = [0.0; 10];
                gains[index] = gain;
                let mut samples: Vec<f32> = (0..96_000)
                    .flat_map(|i| {
                        let angle = TAU * f64::from(hz) * f64::from(i) / RATE;
                        [angle.sin() as f32 * 0.01, 0.0]
                    })
                    .collect();
                Equalizer::default().process(&mut samples, gains);
                assert!(samples.iter().skip(1).step_by(2).all(|&s| s == 0.0));
                let energy: f64 = samples[96_000..]
                    .iter()
                    .map(|&s| f64::from(s).powi(2))
                    .sum();
                let db = 10.0 * (energy / (RATE * 0.01_f64.powi(2) / 2.0)).log10();
                let expected = if index == 0 || index == 9 {
                    gain / 2.0
                } else {
                    gain
                };
                assert!((db - f64::from(expected)).abs() < 0.02, "{hz} Hz: {db} dB");
            }
        }
    }

    #[test]
    fn boosts_are_peak_limited_across_buffer_boundaries() {
        let mut signal: Vec<f32> = (0..4096)
            .flat_map(|i| {
                let value = (i as f32 * 0.1).sin();
                [value, value / 2.0]
            })
            .collect();
        let mut blocks = signal.clone();
        Equalizer::default().process(&mut signal, [12.0; 10]);
        let mut eq = Equalizer::default();
        for block in blocks.chunks_mut(170) {
            eq.process(block, [16.0; 10]);
        }
        assert_eq!(blocks, signal);
        assert!(signal.iter().all(|sample| sample.abs() <= 1.0));
        assert!(signal.chunks_exact(2).all(|s| s[1] == s[0] * 0.5));
    }
}
