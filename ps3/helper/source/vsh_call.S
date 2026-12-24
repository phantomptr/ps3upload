/* u64 vsh_call(u32 function, u64 a, u64 b, u64 c): calls one of the XMB's own functions. Those are known by the
 * address of an 8-byte pair {code, table of contents}, 32 bits each; our compiler expects another form. */
	.section ".opd","aw"
	.align 3
	.globl vsh_call
	.type vsh_call, @function
vsh_call:
	.quad .Lcode, .TOC.@tocbase, 0
	.previous
	.text
	.align 2
.Lcode:
	mflr	%r0
	std	%r0, 16(%r1)
	stdu	%r1, -128(%r1)
	std	%r2, 40(%r1)
	lwz	%r0, 0(%r3)
	lwz	%r2, 4(%r3)
	mtctr	%r0
	mr	%r3, %r4
	mr	%r4, %r5
	mr	%r5, %r6
	bctrl
	ld	%r2, 40(%r1)
	addi	%r1, %r1, 128
	ld	%r0, 16(%r1)
	mtlr	%r0
	blr
