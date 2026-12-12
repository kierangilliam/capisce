import { describe, expect, it } from 'vite-plus/test';
import { highlight_line } from './highlight';

describe('highlight_line', () => {
    it('reads PHP-like pseudocode', () => {
        const html = highlight_line('function load($path) { return $this->cache[$path] ?? null; }');
        expect(html).toContain('<span class="tok-keyword">function</span> <span class="tok-fn">load</span>');
        expect(html).toContain('<span class="tok-variable">$path</span>');
        expect(html).toContain('<span class="tok-literal">$this</span><span class="tok-operator">-&gt;</span>cache');
        expect(html).toContain('<span class="tok-literal">null</span>');
    });

    it('keeps code inside template literals as code', () => {
        const html = highlight_line('throw new Error(`no ${name ?? "file"} at ${path}`);');
        expect(html).toContain(
            '<span class="tok-string">`no </span><span class="tok-operator">${</span>name ?? <span class="tok-string">"file"</span><span class="tok-operator">}</span>',
        );
        expect(html).toContain(
            '<span class="tok-string"> at </span><span class="tok-operator">${</span>path<span class="tok-operator">}</span><span class="tok-string">`</span>',
        );
    });

    it('treats # as a comment only when it starts one', () => {
        expect(highlight_line('x = 1  # note')).toContain('<span class="tok-comment"># note</span>');
        expect(highlight_line('#[derive(Debug)]')).toBe('<span class="tok-comment">#[derive(Debug)]</span>');
        expect(highlight_line('this.#count += 1')).not.toContain('tok-comment');
    });

    it('knows Go function declarations', () => {
        expect(highlight_line('func Serve(addr string) error {')).toContain(
            '<span class="tok-keyword">func</span> <span class="tok-fn">Serve</span>',
        );
    });
});
