import * as THREE from 'three';

/*
 * Macro-lens look: scene → HDR multisampled target with depth, then one
 * full-screen pass doing depth of field (focus on the bottle), a soft vignette,
 * fine film grain, ACES tone mapping and sRGB output.
 */
export interface Dof {
  render(r: THREE.WebGLRenderer, scene: THREE.Scene, cam: THREE.PerspectiveCamera, focus: number, time: number): void;
}

export function createDof(): Dof {
  let rt: THREE.WebGLRenderTarget | null = null;
  const size = new THREE.Vector2();
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      tColor: { value: null }, tDepth: { value: null },
      uNear: { value: 0.01 }, uFar: { value: 12 }, uFocus: { value: 0.5 },
      uRes: { value: new THREE.Vector2(1, 1) }, uTime: { value: 0 }, uStrength: { value: 34 },
    },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `#include <common>
      uniform sampler2D tColor; uniform sampler2D tDepth;
      uniform float uNear; uniform float uFar; uniform float uFocus; uniform vec2 uRes; uniform float uTime; uniform float uStrength;
      varying vec2 vUv;
      float lin(vec2 uv){ float z = texture2D(tDepth, uv).x * 2.0 - 1.0; return 2.0 * uNear * uFar / (uFar + uNear - z * (uFar - uNear)); }
      float coc(float d){ return clamp(abs(1.0 - uFocus / d) * uStrength * (uRes.y / 1000.0), 0.0, 16.0 * uRes.y / 1000.0); }
      void main(){
        float d0 = lin(vUv);
        float c0 = coc(d0);
        vec3 acc = texture2D(tColor, vUv).rgb; float wsum = 1.0;
        if (c0 > 0.6) {
          const int N = 16;
          for (int i = 0; i < N; i++) {
            float fi = float(i);
            float r = sqrt((fi + 0.5) / float(N));
            float a = fi * 2.39996;
            vec2 o = vec2(cos(a), sin(a)) * r * c0 / uRes;
            float ds = lin(vUv + o);
            float cs = coc(ds);
            // don't let sharp, nearer pixels bleed into a blurred background
            float w = ds < d0 ? clamp(cs / max(c0, 1e-3), 0.0, 1.0) : 1.0;
            acc += texture2D(tColor, vUv + o).rgb * w; wsum += w;
          }
        }
        gl_FragColor = vec4(acc / wsum, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        vec2 q = vUv - 0.5;
        gl_FragColor.rgb *= mix(1.0, 0.78, smoothstep(0.25, 0.85, dot(q, q) * 2.2));
        float n = fract(sin(dot(vUv * uRes + uTime * 61.0, vec2(12.9898, 78.233))) * 43758.5453);
        gl_FragColor.rgb += (n - 0.5) * 0.025;
      }`,
    depthTest: false, depthWrite: false,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
  quad.frustumCulled = false;
  const post = new THREE.Scene(); post.add(quad);
  const postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  return {
    render(r, scene, cam, focus, time) {
      r.getDrawingBufferSize(size);
      if (!rt || rt.width !== size.x || rt.height !== size.y) {
        rt?.dispose();
        rt = new THREE.WebGLRenderTarget(size.x, size.y, {
          type: THREE.HalfFloatType, samples: 4,
          depthTexture: new THREE.DepthTexture(size.x, size.y),
        });
      }
      r.setRenderTarget(rt);
      r.render(scene, cam);
      r.setRenderTarget(null);
      const u = mat.uniforms;
      u.tColor.value = rt.texture; u.tDepth.value = rt.depthTexture;
      u.uNear.value = cam.near; u.uFar.value = cam.far; u.uFocus.value = focus;
      u.uRes.value.set(size.x, size.y); u.uTime.value = time % 10;
      r.render(post, postCam);
    },
  };
}
